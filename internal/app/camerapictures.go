package app

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"slices"
	"strings"
	"time"

	"github.com/prusa3d/prusa-connect/internal/app/builtin"
	"github.com/prusa3d/prusa-connect/internal/app/resource"
	"github.com/prusa3d/prusa-connect/internal/extension/supervisor"
	"github.com/prusa3d/prusa-connect/internal/kernel/ref"
	"github.com/prusa3d/prusa-connect/sdk/storageapi"
)

const (
	// cameraPicturesSweep is how often the pictures are looked through. A folder
	// can hold tens of thousands, and the ages are counted in days.
	//
	// The first sweep is that long after the start too. An update from a version
	// that deleted nothing brings the default age with it, and this is the time
	// a person has to set another one.
	cameraPicturesSweep = time.Hour

	// cameraPicturesBatch is how many pictures one call to the storage deletes.
	// A call has a time budget, and a storage that runs past it counts as
	// failing.
	cameraPicturesBatch = 200

	// cameraPictureType is the ending of a stored picture's name.
	cameraPictureType = ".jpg"
)

// cameraPicturesOf is the folder one camera's stored pictures are in, inside
// the storage its declaration names.
func cameraPicturesOf(camera string) string { return "camera/" + camera }

// cameraPictureName is the name a picture taken at an instant is stored under.
func cameraPictureName(taken time.Time) string {
	return taken.UTC().Format(cameraHistoryStamp) + cameraPictureType
}

// cameraPictureTaken reads the instant back out of a stored picture's name. ok
// is false for every name cameraPictureName does not write, so a file somebody
// put beside the pictures is never taken for one.
func cameraPictureTaken(name string) (taken time.Time, ok bool) {
	stamp, found := strings.CutSuffix(name, cameraPictureType)
	if !found {
		return time.Time{}, false
	}

	taken, err := time.Parse(cameraHistoryStamp, stamp)
	if err != nil || cameraPictureName(taken) != name {
		return time.Time{}, false
	}

	return taken, true
}

// cameraPictures deletes the stored pictures of each camera once they are as
// old as its declaration keeps them.
//
// It deletes only a file directly inside the folder of a camera this server
// supervises, under a name the recorder gives. The folder of a camera that was
// removed is left as it is, because nothing says any more how long its pictures
// were meant to stay.
type cameraPictures struct {
	cameras supervisedCameras
	stores  cameraPictureStores
	log     *slog.Logger
	now     func() time.Time
}

// supervisedCameras is the supervision plane as the sweep reads it.
type supervisedCameras interface {
	Supervising(kind ref.Kind) map[ref.Ref]*supervisor.Instance[any]
	Declared(instance ref.Ref) (resource.Declaration, bool)
}

// cameraPictureStores is the storage plane as the sweep reads and deletes
// through it.
type cameraPictureStores interface {
	Serving() []string
	List(ctx context.Context, instance, path string) ([]storageapi.FileInfo, error)
	Stat(ctx context.Context, instance, path string) (storageapi.FileInfo, error)
	DeleteMany(ctx context.Context, instance string, paths []string) error
}

func newCameraPictures(cameras supervisedCameras, stores cameraPictureStores, log *slog.Logger) *cameraPictures {
	return &cameraPictures{cameras: cameras, stores: stores, log: log, now: time.Now}
}

// Run sweeps every cameraPicturesSweep until ctx ends.
func (c *cameraPictures) Run(ctx context.Context) {
	ticker := time.NewTicker(cameraPicturesSweep)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			c.sweep(ctx)
		}
	}
}

// sweep goes through every supervised camera once. A camera whose settings
// cannot be read keeps all its pictures until somebody corrects them.
func (c *cameraPictures) sweep(ctx context.Context) {
	serving := c.stores.Serving()

	for instance := range c.cameras.Supervising(ref.KindCamera) {
		keep, err := c.keepOf(instance)
		if err != nil {
			c.log.WarnContext(ctx, "a camera does not say how long its pictures are kept, so none is deleted",
				"resource", instance.String(), "error", err.Error())

			continue
		}

		if keep.For == 0 || !slices.Contains(serving, keep.Storage) {
			continue
		}

		deleted, err := c.sweepOne(ctx, instance, keep)
		if err != nil && ctx.Err() == nil {
			c.log.WarnContext(ctx, "the old pictures of a camera were not all deleted, the next sweep tries again",
				"resource", instance.String(), "storage_id", keep.Storage, "error", err.Error())
		}

		if deleted > 0 {
			c.log.InfoContext(ctx, "the old pictures of a camera were deleted",
				"resource", instance.String(), "storage_id", keep.Storage,
				"pictures", deleted, "older_than", keep.For.String())
		}
	}
}

// keepOf reads how long a camera keeps its pictures now. A camera that is not
// declared any more keeps them all.
func (c *cameraPictures) keepOf(instance ref.Ref) (builtin.CameraKeep, error) {
	declared, held := c.cameras.Declared(instance)
	if !held {
		return builtin.CameraKeep{}, nil
	}

	return builtin.CameraKeepOf(instance, declared.Spec.Config)
}

// sweepOne deletes one camera's pictures that are older than it keeps them, and
// says how many went.
//
// A first sweep can take minutes, and a deleted picture does not come back. So
// each batch reads the camera's settings and its own pictures again, and the
// sweep of a camera whose settings changed ends there.
func (c *cameraPictures) sweepOne(ctx context.Context, instance ref.Ref, keep builtin.CameraKeep) (int, error) {
	folder := cameraPicturesOf(instance.ID())

	entries, err := c.stores.List(ctx, keep.Storage, folder)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return 0, nil
		}

		return 0, fmt.Errorf("list %s: %w", folder, err)
	}

	cutoff := c.now().Add(-keep.For)
	old := make([]string, 0)

	for _, entry := range entries {
		if cameraPictureExpired(entry, cutoff) {
			old = append(old, folder+"/"+entry.Name)
		}
	}

	deleted := 0

	for batch := range slices.Chunk(old, cameraPicturesBatch) {
		still, refusal := c.stillExpired(ctx, keep.Storage, batch, cutoff)
		if refusal != nil {
			return deleted, refusal
		}

		if now, unreadable := c.keepOf(instance); unreadable != nil || now != keep {
			return deleted, unreadable
		}

		if len(still) == 0 {
			continue
		}

		if err = c.stores.DeleteMany(ctx, keep.Storage, still); err != nil {
			return deleted, fmt.Errorf("delete from %s: %w", folder, err)
		}

		deleted += len(still)
	}

	return deleted, nil
}

// stillExpired returns the paths that are pictures from before the cutoff at
// this moment. Something else may have taken a name since the folder was listed,
// and a storage deletes a folder with everything in it.
func (c *cameraPictures) stillExpired(
	ctx context.Context, storage string, paths []string, cutoff time.Time,
) ([]string, error) {
	still := make([]string, 0, len(paths))

	for _, path := range paths {
		entry, err := c.stores.Stat(ctx, storage, path)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}

		if err != nil {
			return nil, fmt.Errorf("look at %s: %w", path, err)
		}

		if cameraPictureExpired(entry, cutoff) {
			still = append(still, path)
		}
	}

	return still, nil
}

// cameraPictureExpired reports whether an entry is a picture from before the
// cutoff.
//
// The name and the time the storage wrote the file both have to say so. The
// name carries the time the camera gave, and a camera with a wrong clock would
// lose each picture an hour after it was taken. A storage that does not know
// when it wrote a file answers zero, and that file stays.
func cameraPictureExpired(entry storageapi.FileInfo, cutoff time.Time) bool {
	if entry.IsDir || entry.Irregular || entry.MTime <= 0 {
		return false
	}

	taken, ok := cameraPictureTaken(entry.Name)

	return ok && taken.Before(cutoff) && time.Unix(entry.MTime, 0).Before(cutoff)
}
