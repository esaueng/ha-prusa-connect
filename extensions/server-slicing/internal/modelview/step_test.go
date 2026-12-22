package modelview_test

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/prusa3d/prusa-connect/sdk/fileapi"

	"github.com/prusa3d/server-slicing/internal/modelview"
	"github.com/prusa3d/server-slicing/internal/remus"
)

func stepReader(t *testing.T) modelview.Reader {
	t.Helper()

	wasm, err := os.ReadFile("../../ui/vendor/remus-wasm-io/remus_wasm_io_bg.wasm")
	if err != nil {
		t.Fatal(err)
	}

	held := remus.New(wasm, modelview.Patience, slog.New(slog.DiscardHandler))
	held.KeepIn(t.TempDir(), "1.2.3")

	return modelview.Reader{STEP: held}
}

func TestASTEPFileShowsItsSolids(t *testing.T) {
	t.Parallel()

	reader := stepReader(t)

	for name, held := range map[string]struct {
		sample string
		size   string
		bodies string
	}{
		"part.step":     {"block-and-peg-inch.step", "41.3 × 12.7 × 12.7 mm", "2"},
		"assembly.STEP": {"mapped-pair-inch.step", "41.3 × 63.5 × 12.7 mm", "4"},
		"disc.stp":      {"nist-ftc-11-ap203.stp", "63 × 63 × 3 mm", "1"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			file, err := os.ReadFile(filepath.Join("../../ui/src/views/prepare-panel/testdata", held.sample))
			if err != nil {
				t.Fatal(err)
			}

			answered := describeAs(t, reader, name, file)

			want := []fileapi.Fact{
				{Key: "size", Label: "Size", Value: held.size},
				{Key: "bodies", Label: "Bodies", Value: held.bodies},
			}
			if fmt.Sprint(answered.Facts) != fmt.Sprint(want) {
				t.Errorf("the facts are %v, want %v", answered.Facts, want)
			}

			picture := pictureOf(t, answered)
			drawn := 0

			for y := range picture.Bounds().Dy() {
				for x := range picture.Bounds().Dx() {
					if _, _, _, a := picture.At(x, y).RGBA(); a > 0 {
						drawn++
					}
				}
			}

			if all := picture.Bounds().Dx() * picture.Bounds().Dy(); drawn < all/20 {
				t.Errorf("the part covers %d of %d points", drawn, all)
			}
		})
	}
}

// solids answers for every STEP file with what it holds.
type solids struct {
	mesh remus.Mesh
	err  error
}

func (s solids) Read(context.Context, io.ReaderAt, int64, remus.Fineness) (remus.Mesh, error) {
	return s.mesh, s.err
}

func TestASTEPFileThatCannotBeMeshedShowsNothing(t *testing.T) {
	t.Parallel()

	later := time.Now().Add(time.Hour)
	part := box(0, 0, 0, 10, 10, 10)

	for name, held := range map[string]struct {
		solids solids
		want   error
	}{
		"refused":        {solids{err: remus.ErrRefused}, remus.ErrRefused},
		"no triangles":   {solids{mesh: remus.Mesh{STL: binarySTL("", nil), Bodies: 1, Until: later}}, remus.ErrNoSolid},
		"a mesh cut off": {solids{mesh: remus.Mesh{STL: []byte("x"), Bodies: 1, Until: later}}, modelview.ErrNotSTL},
		// Reading and drawing share one limit.
		"its time is over": {
			solids{mesh: remus.Mesh{STL: binarySTL("", part), Bodies: 1, Until: time.Now()}}, context.DeadlineExceeded,
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			answered, err := modelview.Reader{STEP: held.solids}.Of(t.Context(), "part.step", bytes.NewReader(nil), 0)
			if !errors.Is(err, held.want) || len(answered.Thumbnails) != 0 {
				t.Errorf("the answer is %v with %d pictures, want %v", err, len(answered.Thumbnails), held.want)
			}
		})
	}
}

func TestAFileOfAnotherTypeIsNotRead(t *testing.T) {
	t.Parallel()

	for _, name := range []string{"part.3mf", "part", "step", ".stl.txt"} {
		_, err := modelview.Reader{}.Of(t.Context(), name, failing{t}, 100)
		if !errors.Is(err, modelview.ErrUnknown) {
			t.Errorf("the answer about %s is %v, want %v", name, err, modelview.ErrUnknown)
		}
	}
}
