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
// It deletes only what the recorder wrote: a file directly inside the folder of
// a camera this server supervises, under a name the recorder gives. The folder
// of a camera that was removed is left as it is, because nothing says any more
// how long its pictures were meant to stay.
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
		declared, held := c.cameras.Declared(instance)
		if !held {
			continue
		}

		keep, err := builtin.CameraKeepOf(instance, declared.Spec.Config)
		if err != nil {
			c.log.WarnContext(ctx, "a camera does not say how long its pictures are kept, so none is deleted",
				"resource", instance.String(), "error", err.Error())

			continue
		}

		if keep.For == 0 || !slices.Contains(serving, keep.Storage) {
			continue
		}

		deleted, err := c.sweepOne(ctx, instance.ID(), keep)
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

// sweepOne deletes one camera's pictures that are older than it keeps them, and
// says how many went.
func (c *cameraPictures) sweepOne(ctx context.Context, camera string, keep builtin.CameraKeep) (int, error) {
	folder := cameraPicturesOf(camera)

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
		if err = c.stores.DeleteMany(ctx, keep.Storage, batch); err != nil {
			return deleted, fmt.Errorf("delete from %s: %w", folder, err)
		}

		deleted += len(batch)
	}

	return deleted, nil
}

// cameraPictureExpired reports whether an entry is a picture from before the
// cutoff.
//
// The name and the time the storage wrote the file both have to say so. The
// name carries the time the camera gave, and a camera with a wrong clock would
// lose each picture an hour after it was taken. The time of the file alone is
// not enough either, because a storage may not know it and answers zero.
func cameraPictureExpired(entry storageapi.FileInfo, cutoff time.Time) bool {
	if entry.IsDir || entry.Irregular {
		return false
	}

	taken, ok := cameraPictureTaken(entry.Name)

	return ok && taken.Before(cutoff) && time.Unix(entry.MTime, 0).Before(cutoff)
}
