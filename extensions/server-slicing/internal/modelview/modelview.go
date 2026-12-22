// Package modelview answers the core's question about one model
// (ADR-20261027-wvj rules 1 to 12): a picture of the part and its size.
//
// An STL, an OBJ and a STEP file hold a shape and no picture, so without this
// every part in a storage shows the same sign. The picture has the look of the
// ones the Slicing page draws of a plate.
//
// The file comes from whoever uploaded it. Its triangles are read twice, once
// to frame the model and once to draw it, and none of them is kept. An STL
// therefore costs time and no memory, an OBJ the memory of its points, and a
// STEP file what package remus bounds. A file over the limit of its format and
// one that takes longer than [Patience] get no picture.
package modelview

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"math"
	"path"
	"strconv"
	"strings"
	"time"

	"github.com/prusa3d/prusa-connect/sdk/fileapi"
	"github.com/prusa3d/prusa-connect/sdk/storageapi"
	"github.com/prusa3d/prusa-connect/sdk/wirerpc"

	"github.com/prusa3d/server-slicing/internal/remus"
)

const (
	// MaxBytes is the longest STL that is read, about five million triangles.
	MaxBytes = 256 << 20
	// Patience is how long one file may take. The host waits longer for the
	// page of a file, and keeps the answer for the next listing.
	Patience = 15 * time.Second
	// callLimit is how long one call may take in all, with the wait for the
	// file, for the turn of a STEP file and for a first compile. It is a
	// second over what the host waits, so a call that ends here says nothing
	// about the file, and the host asks again.
	callLimit = 21 * time.Second
)

// Types is the file types this module reads for the core. module.yaml names
// the same list under file_analysis, and a test holds the two together.
//
//nolint:gochecknoglobals // a fixed list.
var Types = []string{".stl", ".obj", ".step", ".stp"}

var (
	// ErrUnknown reports a file of a type this module does not read.
	ErrUnknown = errors.New("this module reads no file of this type")
	// ErrTooLarge reports a file over the limit of its format.
	ErrTooLarge = errors.New("the file is too large")
)

// Solids meshes a STEP file.
type Solids interface {
	Read(ctx context.Context, file io.ReaderAt, size int64, fine remus.Fineness) (remus.Mesh, error)
}

// Reader answers the core about models.
type Reader struct {
	// STEP reads the STEP files.
	STEP Solids
}

// Serve answers fileapi.MethodAnalyze. files is the module's storage client.
//
// The context of a call is the one of the session, and it alone bounds each
// read of the file. The limit set here therefore ends a read that a storage
// never answers, which frees the turn of the next STEP file.
func (r Reader) Serve(files *storageapi.Client) wirerpc.Handler {
	answer := fileapi.Serve(files, r.Analyze)

	return func(ctx context.Context, call wirerpc.Call) (any, error) {
		ctx, cancel := context.WithTimeout(ctx, callLimit)
		defer cancel()

		return answer(ctx, call)
	}
}

// Analyze describes the file of one call.
func (r Reader) Analyze(ctx context.Context, params fileapi.Params, file *storageapi.File) (fileapi.Analysis, error) {
	answered, err := r.Of(ctx, params.Name, file, file.Size())
	if err != nil {
		return fileapi.Analysis{}, fmt.Errorf("read %s: %w", params.Name, err)
	}

	return answered, nil
}

// Of describes the model in file, which is size bytes long. Its format is the
// one the ending of name says.
func (r Reader) Of(ctx context.Context, name string, file io.ReaderAt, size int64) (fileapi.Analysis, error) {
	switch strings.ToLower(path.Ext(name)) {
	case ".stl":
		return describeSTL(ctx, file, size)
	case ".obj":
		return describeOBJ(ctx, file, size)
	case ".step", ".stp":
		return r.describeSTEP(ctx, file, size)
	default:
		return fileapi.Analysis{}, ErrUnknown
	}
}

func describeSTL(ctx context.Context, file io.ReaderAt, size int64) (fileapi.Analysis, error) {
	if size > MaxBytes {
		return fileapi.Analysis{}, tooLarge(size, MaxBytes)
	}

	ctx, cancel := context.WithTimeout(ctx, Patience)
	defer cancel()

	seen, picture, err := draw(ctx, func(take func(triangle) error) error { return eachSTL(ctx, file, size, take) })
	if err != nil {
		return fileapi.Analysis{}, err
	}

	if seen.triangles == 0 {
		return fileapi.Analysis{}, ErrNotSTL
	}

	return answer(picture, sizeFact(seen), trianglesFact(seen)), nil
}

func describeOBJ(ctx context.Context, file io.ReaderAt, size int64) (fileapi.Analysis, error) {
	if size > MaxOBJBytes {
		return fileapi.Analysis{}, tooLarge(size, MaxOBJBytes)
	}

	ctx, cancel := context.WithTimeout(ctx, Patience)
	defer cancel()

	points, err := pointsOf(ctx, file, size)
	if err != nil {
		return fileapi.Analysis{}, err
	}

	seen, picture, err := draw(ctx, func(take func(triangle) error) error {
		return eachOBJ(ctx, file, size, points, take)
	})
	if err != nil {
		return fileapi.Analysis{}, err
	}

	if seen.triangles == 0 {
		return fileapi.Analysis{}, ErrNotOBJ
	}

	return answer(picture, sizeFact(seen), trianglesFact(seen)), nil
}

// The mesh of a STEP file is finer than the picture shows. Its size is read
// from the mesh, which lies at most stepDistance inside the exact surface on
// each side, so the size is off by at most half of the tenth it is shown to.
const (
	stepDistance = 0.025
	stepAngle    = 10 * math.Pi / 180
)

func (r Reader) describeSTEP(ctx context.Context, file io.ReaderAt, size int64) (fileapi.Analysis, error) {
	mesh, err := r.STEP.Read(ctx, file, size, remus.Fineness{Distance: stepDistance, Angle: stepAngle})
	if err != nil {
		return fileapi.Analysis{}, err
	}

	ctx, cancel := context.WithDeadline(ctx, mesh.Until)
	defer cancel()

	seen, picture, err := draw(ctx, func(take func(triangle) error) error {
		return eachSTL(ctx, bytes.NewReader(mesh.STL), int64(len(mesh.STL)), take)
	})
	if err != nil {
		return fileapi.Analysis{}, err
	}

	if seen.triangles == 0 {
		return fileapi.Analysis{}, remus.ErrNoSolid
	}

	// The triangles are this module's own, so their number says nothing about
	// the file.
	return answer(picture, sizeFact(seen),
		fileapi.Fact{Key: "bodies", Label: "Bodies", Value: strconv.Itoa(mesh.Bodies)}), nil
}

func tooLarge(size, most int64) error {
	return fmt.Errorf("%w: it has %d bytes, and at most %d are read", ErrTooLarge, size, most)
}

// draw frames the model and draws it. each calls take for every triangle, the
// same ones each time. A model of no triangles has no picture and no error.
func draw(ctx context.Context, each func(take func(triangle) error) error) (*frame, []byte, error) {
	seen := newFrame()

	err := each(func(one triangle) error {
		if drawable(one) {
			seen.add(one)
		}

		return nil
	})
	if err != nil || seen.triangles == 0 {
		return seen, nil, err
	}

	drawn, err := newCanvas(seen)
	if err != nil {
		return nil, nil, err
	}

	err = each(func(one triangle) error {
		if !drawable(one) {
			return nil
		}

		return drawn.fill(ctx, one)
	})
	if err != nil {
		return nil, nil, err
	}

	// A small part is drawn without a look at the clock.
	if err = ctx.Err(); err != nil {
		return nil, nil, fmt.Errorf("draw the model: %w", err)
	}

	picture, err := drawn.png()

	return seen, picture, err
}

func answer(picture []byte, facts ...fileapi.Fact) fileapi.Analysis {
	return fileapi.Analysis{
		Thumbnails: []fileapi.Thumbnail{{MediaType: fileapi.MediaPNG, Width: edge, Height: edge, Data: picture}},
		Facts:      facts,
	}
}

func sizeFact(seen *frame) fileapi.Fact {
	return fileapi.Fact{Key: "size", Label: "Size", Value: sizeText(seen.size())}
}

func trianglesFact(seen *frame) fileapi.Fact {
	return fileapi.Fact{Key: "triangles", Label: "Triangles", Value: strconv.Itoa(seen.triangles)}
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
