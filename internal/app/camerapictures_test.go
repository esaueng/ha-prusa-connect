package app

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path"
	"path/filepath"
	"slices"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/prusa3d/prusa-connect/internal/app/resource"
	"github.com/prusa3d/prusa-connect/internal/extension/supervisor"
	"github.com/prusa3d/prusa-connect/internal/kernel/ref"
	"github.com/prusa3d/prusa-connect/sdk/storageapi"
)

// declaredCameras is a supervision plane that holds these cameras, each with
// its settings.
type declaredCameras map[string]string

func (c declaredCameras) Supervising(ref.Kind) map[ref.Ref]*supervisor.Instance[any] {
	out := make(map[ref.Ref]*supervisor.Instance[any], len(c))

	for name := range c {
		instance, err := ref.New(ref.KindCamera, name)
		if err != nil {
			panic(err)
		}

		out[instance] = nil
	}

	return out
}

func (c declaredCameras) Declared(instance ref.Ref) (resource.Declaration, bool) {
	config, held := c[instance.ID()]

	return resource.Declaration{Spec: resource.Spec{Config: json.RawMessage(config)}}, held
}

// putPicture writes a file into the storage as if it had been there since
// written.
func putPicture(t *testing.T, root, name string, written time.Time) {
	t.Helper()

	at := filepath.Join(root, filepath.FromSlash(name))
	require.NoError(t, os.MkdirAll(filepath.Dir(at), 0o755))
	require.NoError(t, os.WriteFile(at, []byte("picture"), 0o600))
	require.NoError(t, os.Chtimes(at, written, written))
}

// The sweep over a real storage on a disk: what is old goes, and everything
// else stays, whoever put it there.
func TestOldCameraPicturesAreDeletedAndNothingElseIs(t *testing.T) {
	t.Parallel()

	synctest.Test(t, func(t *testing.T) {
		root := t.TempDir()
		plane := planeOver(t, root)
		now := time.Now()
		ago := func(days int) time.Time { return now.Add(-time.Duration(days)*24*time.Hour - time.Minute) }
		picture := func(camera string, taken time.Time) string {
			return cameraPicturesOf(camera) + "/" + cameraPictureName(taken)
		}

		gone := []string{
			picture("week", ago(7)), picture("week", ago(400)), picture("day", ago(1)), picture("off", ago(8)),
		}
		stays := map[string]time.Time{
			picture("week", ago(6)): ago(6),
			picture("week", now):    now,
			// A camera with a wrong clock: the picture was stored just now.
			picture("week", ago(3000)): now,
			// A restored backup keeps the names and has new times.
			picture("day", ago(30)):                           now,
			picture("always", ago(400)):                       ago(400),
			picture("mistyped", ago(400)):                     ago(400),
			picture("removed", ago(400)):                      ago(400),
			picture("elsewhere", ago(400)):                    ago(400),
			"camera/week/first-layer.jpg":                     ago(400),
			"camera/week/20200101.jpg":                        ago(400),
			"camera/week/notes.txt":                           ago(400),
			"camera/" + cameraPictureName(ago(400)):           ago(400),
			cameraPictureName(ago(400)):                       ago(400),
			"camera/week/kept/" + cameraPictureName(ago(400)): ago(400),
			"part.gcode":                                      ago(400),
		}

		for _, name := range gone {
			taken, ok := cameraPictureTaken(filepath.Base(name))
			require.True(t, ok, name)
			putPicture(t, root, name, taken)
		}

		for name, written := range stays {
			putPicture(t, root, name, written)
		}

		sweep := newCameraPictures(declaredCameras{
			"week":      `{"snapshot_every":"30s","snapshot_storage":"bench"}`,
			"day":       `{"snapshot_every":"30s","snapshot_storage":"bench","snapshot_keep":"24h"}`,
			"off":       `{"snapshot_storage":"bench"}`,
			"always":    `{"snapshot_storage":"bench","snapshot_keep":"0"}`,
			"mistyped":  `{"snapshot_storage":"bench","snapshot_keep":"30d"}`,
			"elsewhere": `{"snapshot_storage":"nowhere"}`,
			"empty":     `{"snapshot_storage":"bench"}`,
		}, plane.stores, discard())
		sweep.sweep(t.Context())

		for _, name := range gone {
			require.False(t, onDisk(root, name), "%s is still there", name)
		}

		for name := range stays {
			require.True(t, onDisk(root, name), "%s was deleted", name)
		}
	})
}

// fewStores is a storage that holds these entries and counts what it is asked
// to delete.
type fewStores struct {
	entries []storageapi.FileInfo
	refuse  error
	// now is what the storage holds under a name by the time it is looked at
	// again, for a name that changed since the listing.
	now map[string]storageapi.FileInfo
	// onDelete runs with each deletion.
	onDelete func()

	mu      sync.Mutex
	batches []int
}

func (s *fewStores) Serving() []string { return []string{"local"} }

func (s *fewStores) List(context.Context, string, string) ([]storageapi.FileInfo, error) {
	return s.entries, nil
}

func (s *fewStores) DeleteMany(_ context.Context, _ string, paths []string) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	s.batches = append(s.batches, len(paths))

	if s.onDelete != nil {
		s.onDelete()
	}

	return s.refuse
}

func (s *fewStores) Stat(_ context.Context, _, name string) (storageapi.FileInfo, error) {
	name = path.Base(name)
	if changed, ok := s.now[name]; ok {
		return changed, nil
	}

	for _, entry := range s.entries {
		if entry.Name == name {
			return entry, nil
		}
	}

	return storageapi.FileInfo{}, os.ErrNotExist
}

// deleted is how many pictures each call so far was to delete.
func (s *fewStores) deleted() []int {
	s.mu.Lock()
	defer s.mu.Unlock()

	return slices.Clone(s.batches)
}

func oldPictures(count int) []storageapi.FileInfo {
	out := make([]storageapi.FileInfo, 0, count)
	for i := range count {
		out = append(out, storageapi.FileInfo{Name: cameraPictureName(time.Unix(int64(i), 0)), MTime: int64(i) + 1})
	}

	return out
}

// sweepBedCam sweeps the one camera these tests declare, as its settings say.
func sweepBedCam(t *testing.T, cameras declaredCameras, held *fewStores) (int, error) {
	t.Helper()

	bedCam, err := ref.New(ref.KindCamera, "bed-cam")
	require.NoError(t, err)

	sweep := newCameraPictures(cameras, held, discard())
	keep, err := sweep.keepOf(bedCam)
	require.NoError(t, err)

	return sweep.sweepOne(t.Context(), bedCam, keep)
}

// A person who chooses Never while a long sweep runs keeps what is left. A
// setting that became unreadable, and a camera that was removed, end it too.
func TestASweepEndsWhenTheCameraKeepsItsPicturesLonger(t *testing.T) {
	t.Parallel()

	for name, change := range map[string]func(declaredCameras){
		"never":      func(c declaredCameras) { c["bed-cam"] = `{"snapshot_keep":"0"}` },
		"unreadable": func(c declaredCameras) { c["bed-cam"] = `{"snapshot_keep":"30d"}` },
		"removed":    func(c declaredCameras) { delete(c, "bed-cam") },
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			cameras := declaredCameras{"bed-cam": `{}`}
			held := &fewStores{
				entries:  oldPictures(3 * cameraPicturesBatch),
				onDelete: func() { change(cameras) },
			}

			deleted, err := sweepBedCam(t, cameras, held)
			require.Equal(t, name == "unreadable", err != nil)
			require.Equal(t, cameraPicturesBatch, deleted)
			require.Equal(t, []int{cameraPicturesBatch}, held.deleted())
		})
	}
}

// The storage deletes a folder with everything in it, so a name is looked at
// again before it goes. One that is gone is no failure.
func TestANameThatChangedSinceTheListingIsNotDeleted(t *testing.T) {
	t.Parallel()

	entries := oldPictures(4)
	folder, again := entries[0], entries[1]
	folder.IsDir = true
	again.MTime = time.Now().Unix()

	held := &fewStores{entries: entries, now: map[string]storageapi.FileInfo{folder.Name: folder, again.Name: again}}
	deleted, err := sweepBedCam(t, declaredCameras{"bed-cam": `{}`}, held)
	require.NoError(t, err)
	require.Equal(t, 2, deleted)
	require.Equal(t, []int{2}, held.deleted())
}

// The name alone may come from a camera with a wrong clock.
func TestAPictureOfUnknownAgeStays(t *testing.T) {
	t.Parallel()

	entries := oldPictures(1)
	entries[0].MTime = 0

	held := &fewStores{entries: entries}
	deleted, err := sweepBedCam(t, declaredCameras{"bed-cam": `{}`}, held)
	require.NoError(t, err)
	require.Zero(t, deleted)
	require.Empty(t, held.deleted())
}

// A first sweep may find years of pictures. Each call to the storage has a time
// budget, so they go in batches.
func TestManyOldPicturesAreDeletedInBatches(t *testing.T) {
	t.Parallel()

	held := &fewStores{entries: oldPictures(2*cameraPicturesBatch + 1)}
	deleted, err := sweepBedCam(t, declaredCameras{"bed-cam": `{}`}, held)
	require.NoError(t, err)
	require.Equal(t, 2*cameraPicturesBatch+1, deleted)
	require.Equal(t, []int{cameraPicturesBatch, cameraPicturesBatch, 1}, held.deleted())
}

// A storage that refuses is asked once and not for every batch, and the next
// sweep tries again.
func TestARefusedDeletionStopsTheSweepOfThatCamera(t *testing.T) {
	t.Parallel()

	full := errors.New("read only")
	held := &fewStores{entries: oldPictures(3 * cameraPicturesBatch), refuse: full}
	deleted, err := sweepBedCam(t, declaredCameras{"bed-cam": `{}`}, held)
	require.ErrorIs(t, err, full)
	require.Zero(t, deleted)
	require.Len(t, held.deleted(), 1)
}

// The sweep runs every hour and ends with the server. The first hour is free of
// it, so an update leaves time to choose another age.
func TestTheSweepOfOldPicturesRunsEveryHour(t *testing.T) {
	t.Parallel()

	synctest.Test(t, func(t *testing.T) {
		held := &fewStores{entries: oldPictures(1)}
		sweep := newCameraPictures(declaredCameras{"bed-cam": `{}`}, held, discard())
		// The bubble's clock starts in 2000, long after the pictures.
		ctx, cancel := context.WithCancel(t.Context())
		ended := make(chan struct{})

		go func() {
			defer close(ended)

			sweep.Run(ctx)
		}()

		time.Sleep(cameraPicturesSweep - time.Second)
		synctest.Wait()
		require.Empty(t, held.deleted())

		time.Sleep(2 * time.Second)
		synctest.Wait()
		require.Len(t, held.deleted(), 1)

		time.Sleep(2 * cameraPicturesSweep)
		synctest.Wait()
		require.Len(t, held.deleted(), 3)

		cancel()
		<-ended
	})
}
