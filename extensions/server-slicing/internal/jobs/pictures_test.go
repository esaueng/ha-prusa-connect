package jobs_test

import (
	"archive/zip"
	"bytes"
	"context"
	"image"
	"image/png"
	"maps"
	"os"
	"reflect"
	"slices"
	"testing"

	"github.com/prusa3d/server-slicing/internal/fixture"
	"github.com/prusa3d/server-slicing/internal/gcodemeta"
	"github.com/prusa3d/server-slicing/internal/jobs"
	"github.com/prusa3d/server-slicing/internal/runner"
	"github.com/prusa3d/server-slicing/internal/thumbnails"
)

// A project the page wrote carries the pictures of its plate, and the job
// writes them into the G-code in the format the printer preset asks for.
func TestThePicturesOfThePlateAreWrittenIntoTheGCode(t *testing.T) {
	t.Parallel()

	for _, tc := range []struct {
		name   string
		mode   string
		format runner.Format
	}{
		{"binary", "binary", runner.Binary},
		{"text", "text", runner.Text},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()

			w := setUp(t, jobs.Deps{})
			data, err := fixture.Project{
				At: [][2]float64{{100, 100}}, Mode: tc.mode,
				Settings: append(append([]string{}, fixture.Bed200...),
					"thumbnails = 16x16/QOI, 313x173/QOI, 440x240/QOI, 480x240/QOI, 300x300/PNG"),
				// The project has no 480x240 picture.
				Pictures: [][2]int{{16, 16}, {313, 173}, {440, 240}, {300, 300}},
			}.Bytes()
			if err != nil {
				t.Fatal(err)
			}

			w.shelf.put("plate.3mf", data)
			w.manager.Start(t.Context())

			job, err := w.manager.Submit(t.Context(), jobs.Request{
				By: alice, Source: jobs.Source{Storage: "shelf", Path: "plate.3mf"}, Format: tc.format,
			})
			if err != nil {
				t.Fatal(err)
			}

			done := w.wait(t, job.ID)
			if done.State != jobs.Done {
				t.Fatalf("the job ended as %s %+v", done.State, done.Error)
			}

			want := []gcodemeta.Thumbnail{
				{Format: "qoi", Width: 16, Height: 16}, {Format: "qoi", Width: 313, Height: 173},
				{Format: "qoi", Width: 440, Height: 240}, {Format: "png", Width: 300, Height: 300},
			}
			if !reflect.DeepEqual(done.Result.Thumbnails, want) {
				t.Fatalf("the result lists %v", done.Result.Thumbnails)
			}

			if !reflect.DeepEqual(done.Result.Warnings, []string{
				"the printer preset asks for a 480x240 picture and the project carries none",
			}) {
				t.Fatalf("the result warns %q", done.Result.Warnings)
			}

			// The file in the storage is the one with the pictures.
			written, _ := w.shelf.get(done.Result.Path)
			if int64(len(written)) != done.Result.Size || len(written) < 1000 {
				t.Fatalf("the storage holds %d bytes and the result says %d", len(written), done.Result.Size)
			}
		})
	}
}

// A project with no pictures, such as one another program saved, is sliced
// as before: no pictures and no warning.
func TestAProjectWithNoPicturesIsSlicedAsItIs(t *testing.T) {
	t.Parallel()

	w := setUp(t, jobs.Deps{})
	data, err := fixture.Project{
		At: [][2]float64{{100, 100}}, Mode: "binary",
		Settings: append(append([]string{}, fixture.Bed200...), "thumbnails = 16x16/QOI"),
	}.Bytes()
	if err != nil {
		t.Fatal(err)
	}

	w.shelf.put("plate.3mf", data)
	w.manager.Start(t.Context())

	job, err := w.manager.Submit(t.Context(), jobs.Request{
		By: alice, Source: jobs.Source{Storage: "shelf", Path: "plate.3mf"},
	})
	if err != nil {
		t.Fatal(err)
	}

	done := w.wait(t, job.ID)
	if done.State != jobs.Done || len(done.Result.Thumbnails) != 0 || len(done.Result.Warnings) != 0 {
		t.Fatalf("the job ended as %s %+v %+v", done.State, done.Error, done.Result)
	}

	if written, _ := w.shelf.get(done.Result.Path); len(written) != 10 {
		t.Fatalf("the G-code changed to %d bytes", len(written))
	}
}

// The page's own project, with the pictures it stores, is sliced with a
// profile whose printer asks for them. The geometry-only copy the slicer
// reads drops the pictures, and the job still writes them from the project.
func TestThePageProjectWithPicturesIsSlicedWithAProfile(t *testing.T) {
	t.Parallel()

	page, err := os.ReadFile("../../ui/src/plate/testdata/plate-objects.3mf")
	if err != nil {
		t.Fatal(err)
	}

	withPictures := addEntries(t, page, map[string][]byte{
		thumbnails.PictureName(16, 16):   pngOf(t, 16, 16),
		thumbnails.PictureName(313, 173): pngOf(t, 313, 173),
	})

	w := setUp(t, jobs.Deps{
		STLProfiles: map[string]string{"core-one": "filament_type = PETG\nthumbnails = 16x16/QOI, 313x173/QOI\n"},
		Run: func(_ context.Context, spec runner.Spec, _ runner.Progress) (runner.Result, error) {
			return labelledGcode(spec, "Sparse", "Dense", "Tee")
		},
	})
	w.shelf.put("plate.3mf", withPictures)
	w.manager.Start(t.Context())

	queued, err := w.manager.Submit(t.Context(), jobs.Request{
		By: alice, Source: jobs.Source{Storage: "shelf", Path: "plate.3mf"}, Profile: "core-one",
	})
	if err != nil {
		t.Fatal(err)
	}

	done := w.wait(t, queued.ID)
	if done.State != jobs.Done || len(done.Result.Objects) != 3 {
		t.Fatalf("the page's project ended as %s %+v", done.State, done.Error)
	}

	want := []gcodemeta.Thumbnail{{Format: "qoi", Width: 16, Height: 16}, {Format: "qoi", Width: 313, Height: 173}}
	if !reflect.DeepEqual(done.Result.Thumbnails, want) || len(done.Result.Warnings) != 0 {
		t.Fatalf("the result lists %v and warns %q", done.Result.Thumbnails, done.Result.Warnings)
	}
}

func pngOf(t *testing.T, width, height int) []byte {
	t.Helper()

	var out bytes.Buffer
	if err := png.Encode(&out, image.NewNRGBA(image.Rect(0, 0, width, height))); err != nil {
		t.Fatal(err)
	}

	return out.Bytes()
}

// addEntries copies a zip and adds entries to it.
func addEntries(t *testing.T, archive []byte, more map[string][]byte) []byte {
	t.Helper()

	read, err := zip.NewReader(bytes.NewReader(archive), int64(len(archive)))
	if err != nil {
		t.Fatal(err)
	}

	var out bytes.Buffer

	writer := zip.NewWriter(&out)
	for _, entry := range read.File {
		if err = writer.Copy(entry); err != nil {
			t.Fatal(err)
		}
	}

	for _, name := range slices.Sorted(maps.Keys(more)) {
		entry, createErr := writer.Create(name)
		if createErr != nil {
			t.Fatal(createErr)
		}

		if _, err = entry.Write(more[name]); err != nil {
			t.Fatal(err)
		}
	}

	if err = writer.Close(); err != nil {
		t.Fatal(err)
	}

	return out.Bytes()
}
