// Package stlview answers the core's question about one .stl file
// (ADR-20261027-wvj rules 1 to 12): a picture of the part, its size and its
// triangles.
//
// An STL holds triangles and no picture, so without this every part in a
// storage shows the same sign. The picture has the look of the ones the
// Slicing page draws of a plate.
//
// The file comes from whoever uploaded it. It is read twice in pieces, once
// to frame the model and once to draw it, so its length costs time and no
// memory. A file over [MaxBytes] and one that takes longer than [Patience]
// get no picture.
package stlview

import (
	"context"
	"fmt"
	"io"
	"math"
	"strconv"
	"time"

	"github.com/prusa3d/prusa-connect/sdk/fileapi"
	"github.com/prusa3d/prusa-connect/sdk/storageapi"
)

const (
	// MaxBytes is the longest file that is read, about five million triangles.
	MaxBytes = 256 << 20
	// Patience is how long one file may take. The host waits longer for the
	// page of a file, and keeps the answer for the next listing.
	Patience = 15 * time.Second
)

// Types is the file types this module reads for the core. module.yaml names
// the same list under file_analysis, and a test holds the two together.
//
//nolint:gochecknoglobals // a fixed list.
var Types = []string{".stl"}

// Analyze is what the module serves as fileapi.MethodAnalyze.
func Analyze(ctx context.Context, params fileapi.Params, file *storageapi.File) (fileapi.Analysis, error) {
	answered, err := Of(ctx, file, file.Size())
	if err != nil {
		return fileapi.Analysis{}, fmt.Errorf("read %s: %w", params.Name, err)
	}

	return answered, nil
}

// Of describes the STL in file, which is size bytes long.
func Of(ctx context.Context, file io.ReaderAt, size int64) (fileapi.Analysis, error) {
	if size > MaxBytes {
		return fileapi.Analysis{}, fmt.Errorf("the file is %d bytes, and at most %d are read", size, int64(MaxBytes))
	}

	ctx, cancel := context.WithTimeout(ctx, Patience)
	defer cancel()

	seen := newFrame()

	err := each(ctx, file, size, func(one triangle) error {
		if drawable(one) {
			seen.add(one)
		}

		return nil
	})
	if err != nil {
		return fileapi.Analysis{}, err
	}

	if seen.triangles == 0 {
		return fileapi.Analysis{}, ErrNotSTL
	}

	drawn, err := newCanvas(seen)
	if err != nil {
		return fileapi.Analysis{}, err
	}

	err = each(ctx, file, size, func(one triangle) error {
		if !drawable(one) {
			return nil
		}

		return drawn.fill(ctx, one)
	})
	if err != nil {
		return fileapi.Analysis{}, err
	}

	// A small part is drawn without a look at the clock.
	if err = ctx.Err(); err != nil {
		return fileapi.Analysis{}, fmt.Errorf("draw the model: %w", err)
	}

	picture, err := drawn.png()
	if err != nil {
		return fileapi.Analysis{}, err
	}

	return fileapi.Analysis{
		Thumbnails: []fileapi.Thumbnail{{MediaType: fileapi.MediaPNG, Width: edge, Height: edge, Data: picture}},
		Facts: []fileapi.Fact{
			{Key: "size", Label: "Size", Value: sizeText(seen.size())},
			{Key: "triangles", Label: "Triangles", Value: strconv.Itoa(seen.triangles)},
		},
	}, nil
}

// drawable is false for a triangle with a corner that is no place, which a
// damaged file may hold.
func drawable(one triangle) bool {
	return one[0].finite() && one[1].finite() && one[2].finite()
}

// sizeText is the size as a person reads it, to a tenth of a millimetre.
func sizeText(size vec) string {
	return tenths(size.x) + " × " + tenths(size.y) + " × " + tenths(size.z) + " mm"
}

func tenths(length float64) string {
	const ten = 10

	return strconv.FormatFloat(math.Round(length*ten)/ten, 'f', -1, 64)
}
