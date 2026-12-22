package modelview_test

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"math"
	"os"
	"strings"
	"testing"

	"github.com/prusa3d/prusa-connect/sdk/fileapi"

	"github.com/prusa3d/server-slicing/internal/modelview"
)

type corner [3]float32

type facet [3]corner

// box is the twelve triangles of a box standing at (x, y, z).
func box(x, y, z, wide, deep, high float32) []facet {
	at := func(right, back, top int) corner {
		return corner{x + float32(right)*wide, y + float32(back)*deep, z + float32(top)*high}
	}
	side := func(a, b, c, d corner) []facet { return []facet{{a, b, c}, {a, c, d}} }

	var out []facet

	out = append(out, side(at(0, 0, 0), at(0, 1, 0), at(1, 1, 0), at(1, 0, 0))...)
	out = append(out, side(at(0, 0, 1), at(1, 0, 1), at(1, 1, 1), at(0, 1, 1))...)
	out = append(out, side(at(0, 0, 0), at(1, 0, 0), at(1, 0, 1), at(0, 0, 1))...)
	out = append(out, side(at(0, 1, 0), at(0, 1, 1), at(1, 1, 1), at(1, 1, 0))...)
	out = append(out, side(at(0, 0, 0), at(0, 0, 1), at(0, 1, 1), at(0, 1, 0))...)

	return append(out, side(at(1, 0, 0), at(1, 1, 0), at(1, 1, 1), at(1, 0, 1))...)
}

// binarySTL writes the triangles after an 80 byte header that starts with
// title. The normals are zeros, as many programs write them.
func binarySTL(title string, facets []facet) []byte {
	out := make([]byte, 80, 84+50*len(facets))
	copy(out, title)
	out = binary.LittleEndian.AppendUint32(out, uint32(len(facets)))

	for _, one := range facets {
		out = append(out, make([]byte, 12)...)

		for _, point := range one {
			for _, value := range point {
				out = binary.LittleEndian.AppendUint32(out, math.Float32bits(value))
			}
		}

		out = append(out, 0, 0)
	}

	return out
}

func textSTL(facets []facet) []byte {
	var out strings.Builder

	out.WriteString("solid part\r\n")

	for _, one := range facets {
		out.WriteString("  facet normal 0 0 0\r\n    outer loop\r\n")

		for _, point := range one {
			fmt.Fprintf(&out, "      vertex %e %g %g\r\n", point[0], point[1], point[2])
		}

		out.WriteString("    endloop\r\n  endfacet\r\n")
	}

	out.WriteString("endsolid part\r\n")

	return []byte(out.String())
}

// describe describes an STL.
func describe(t *testing.T, file []byte) fileapi.Analysis {
	t.Helper()

	return describeAs(t, modelview.Reader{}, "part.stl", file)
}

func describeAs(t *testing.T, reader modelview.Reader, name string, file []byte) fileapi.Analysis {
	t.Helper()

	answered, err := reader.Of(t.Context(), name, bytes.NewReader(file), int64(len(file)))
	if err != nil {
		t.Fatal(err)
	}

	if err = answered.Validate(); err != nil {
		t.Fatalf("the host refuses the answer: %v", err)
	}

	return answered
}

func pictureOf(t *testing.T, answered fileapi.Analysis) image.Image {
	t.Helper()

	if len(answered.Thumbnails) != 1 {
		t.Fatalf("the answer has %d pictures", len(answered.Thumbnails))
	}

	held := answered.Thumbnails[0]

	picture, err := png.Decode(bytes.NewReader(held.Data))
	if err != nil {
		t.Fatal(err)
	}

	if size := picture.Bounds().Size(); size.X != held.Width || size.Y != held.Height {
		t.Errorf("the picture is %v and the answer says %d x %d", size, held.Width, held.Height)
	}

	return picture
}

func TestEveryKindOfSTLIsRead(t *testing.T) {
	t.Parallel()

	part := box(10, -5, 0, 60, 40.25, 24)

	for name, file := range map[string][]byte{
		"binary":                                   binarySTL("made by a program", part),
		"binary that starts as a text one does":    binarySTL("solid part", part),
		"binary with bytes after the last of them": append(binarySTL("", part), 1, 2, 3),
		"text":             textSTL(part),
		"text in capitals": bytes.ToUpper(textSTL(part)),
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			want := []fileapi.Fact{
				{Key: "size", Label: "Size", Value: "60 × 40.3 × 24 mm"},
				{Key: "triangles", Label: "Triangles", Value: "12"},
			}

			answered := describe(t, file)
			if fmt.Sprint(answered.Facts) != fmt.Sprint(want) {
				t.Errorf("the facts are %v, want %v", answered.Facts, want)
			}

			pictureOf(t, answered)
		})
	}
}

// The part fills the picture up to its margin and stands on a clear ground.
func TestThePictureFramesThePart(t *testing.T) {
	t.Parallel()

	picture := pictureOf(t, describe(t, binarySTL("", box(1000, 2000, 0, 20, 20, 20))))
	size := picture.Bounds().Size()

	alpha := func(x, y int) uint32 {
		_, _, _, a := picture.At(x, y).RGBA()

		return a
	}

	if alpha(size.X/2, size.Y/2) != math.MaxUint16 {
		t.Error("the middle of the picture is clear")
	}

	for _, at := range []image.Point{{}, {X: size.X - 1}, {Y: size.Y - 1}, {X: size.X - 1, Y: size.Y - 1}} {
		if alpha(at.X, at.Y) != 0 {
			t.Errorf("the corner %v is not clear", at)
		}
	}

	top, bottom := size.Y, 0

	for y := range size.Y {
		for x := range size.X {
			if alpha(x, y) > 0 {
				top, bottom = min(top, y), max(bottom, y)
			}
		}
	}

	// A cube is higher than wide from here, so its height fills the picture up
	// to the margin of 8 percent.
	if top < size.Y*7/100 || top > size.Y*9/100 || size.Y-1-bottom < size.Y*7/100 || size.Y-1-bottom > size.Y*9/100 {
		t.Errorf("the part goes from %d to %d of %d", top, bottom, size.Y)
	}
}

// mustMatch fails when two files that hold the same part give two pictures.
func mustMatch(t *testing.T, first, last image.Image) {
	t.Helper()

	for y := range first.Bounds().Dy() {
		for x := range first.Bounds().Dx() {
			if first.At(x, y) != last.At(x, y) {
				t.Fatalf("the pictures differ at %d, %d: %v and %v", x, y, first.At(x, y), last.At(x, y))
			}
		}
	}
}

// A text STL may place a part far from the origin, where the depths of its two
// sides differ in their last digits alone.
func TestWhatIsNearerHidesWhatIsBehindFarAway(t *testing.T) {
	t.Parallel()

	const far = 1_000_000_000

	side := func(back int, tilt int) string {
		return fmt.Sprintf("facet\nvertex 0 %d 0\nvertex 40 %d 0\nvertex 0 %d 40\nendfacet\n",
			far+back, far+back, far+back+tilt)
	}
	draw := func(facets string) image.Image {
		return pictureOf(t, describe(t, []byte("solid part\n"+facets+"endsolid part\n")))
	}

	mustMatch(t, draw(side(0, 0)+side(1, 20)), draw(side(1, 20)+side(0, 0)))
}

// A small box before a large one is drawn over it, whichever comes first in
// the file, and each side of a box has a shade of its own.
func TestWhatIsNearerHidesWhatIsBehind(t *testing.T) {
	t.Parallel()

	wall := box(-50, 50, -50, 100, 2, 100)
	small := box(-10, 0, -10, 20, 2, 20)

	first := pictureOf(t, describe(t, binarySTL("", append(append([]facet{}, wall...), small...))))
	last := pictureOf(t, describe(t, binarySTL("", append(append([]facet{}, small...), wall...))))
	mustMatch(t, first, last)

	shades := map[color.Color]int{}

	for y := range first.Bounds().Dy() {
		for x := range first.Bounds().Dx() {
			if _, _, _, a := first.At(x, y).RGBA(); a == math.MaxUint16 {
				shades[first.At(x, y)]++
			}
		}
	}

	large := 0

	for _, points := range shades {
		if points > 50 {
			large++
		}
	}

	if large < 3 {
		t.Errorf("the picture has %d shades, want one for the front, the top and the side", large)
	}
}

func TestAFileThatIsNoPartIsRefused(t *testing.T) {
	t.Parallel()

	part := box(0, 0, 0, 1, 1, 1)
	nowhere := float32(math.NaN())
	far := float32(math.Inf(1))

	for name, held := range map[string]struct {
		file []byte
		want error
	}{
		"empty":                     {nil, modelview.ErrNotSTL},
		"something else":            {[]byte(strings.Repeat("G1 X10 Y10\n", 40)), modelview.ErrNotSTL},
		"a text file cut short":     {[]byte("solid part\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\n"), modelview.ErrNotSTL},
		"a corner that is no text":  {[]byte("solid part\nfacet\nvertex 1 2 x\n"), modelview.ErrNotSTL},
		"a binary file cut short":   {binarySTL("", part)[:300], modelview.ErrNotSTL},
		"a file of no triangles":    {binarySTL("", nil), modelview.ErrNotSTL},
		"corners that are no place": {binarySTL("", []facet{{{nowhere}, {}, {}}, {{far}, {}, {}}}), modelview.ErrNotSTL},
		"a part of one point":       {binarySTL("", []facet{{}}), nil},
		"a text of numbers past it": {
			[]byte("solid part\nfacet\nvertex 1e308 1e308 1e308\nvertex -1e308 0 0\nvertex 0 0 0\n"), nil,
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			_, err := modelview.Reader{}.Of(t.Context(), "part.stl", bytes.NewReader(held.file), int64(len(held.file)))
			if err == nil || (held.want != nil && !errors.Is(err, held.want)) {
				t.Errorf("the answer is %v, want %v", err, held.want)
			}
		})
	}
}

// A damaged triangle is left out, and the rest of the part is drawn.
func TestADamagedTriangleIsLeftOut(t *testing.T) {
	t.Parallel()

	nowhere := float32(math.NaN())
	part := append(box(0, 0, 0, 5, 6, 7), facet{{nowhere}, {1}, {2}})

	if got := describe(t, binarySTL("", part)).Facts; got[0].Value != "5 × 6 × 7 mm" || got[1].Value != "12" {
		t.Errorf("the facts are %v", got)
	}
}

// failing is a file nobody may read.
type failing struct{ t *testing.T }

func (f failing) ReadAt([]byte, int64) (int, error) {
	f.t.Error("the file was read")

	return 0, os.ErrInvalid
}

func TestAFilePastTheLimitIsNotRead(t *testing.T) {
	t.Parallel()

	_, err := modelview.Reader{}.Of(t.Context(), "part.stl", failing{t}, modelview.MaxBytes+1)
	if err == nil {
		t.Error("the file was described")
	}
}

// The file was cut short after the server told its length.
func TestAFileThatEndsEarlyIsRefused(t *testing.T) {
	t.Parallel()

	whole := binarySTL("part", box(0, 0, 0, 10, 10, 10))

	_, err := modelview.Reader{}.Of(t.Context(), "part.stl", bytes.NewReader(whole[:len(whole)-70]), int64(len(whole)))
	if err == nil {
		t.Error("a file that ended early was drawn")
	}
}

// Every triangle fills the picture, which is the most a short file can cost.
// The caller has given up, and the work ends with it.
func TestTheWorkEndsWithTheCaller(t *testing.T) {
	t.Parallel()

	part := make([]facet, 19_000)
	for at := range part {
		part[at] = facet{{-100, 0, -100}, {100, 0, -100}, {0, 0, 100}}
	}

	file := binarySTL("", part)

	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()

	reads := 0
	reader := readerFunc(func(into []byte, from int64) (int, error) {
		// The header and the triangles are read once to frame the part. The
		// caller leaves as they are read again.
		if reads++; reads == 4 {
			defer cancel()
		}

		return bytes.NewReader(file).ReadAt(into, from)
	})

	_, err := modelview.Reader{}.Of(ctx, "part.stl", reader, int64(len(file)))
	if !errors.Is(err, context.Canceled) {
		t.Errorf("the answer is %v, want the work to end", err)
	}
}

// One triangle is read and drawn before the work looks whether it is still
// wanted.
func TestAShortFileIsNotDrawnForNobody(t *testing.T) {
	t.Parallel()

	file := binarySTL("", []facet{{{0, 0, 0}, {10, 0, 0}, {0, 0, 10}}})

	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()

	reads := 0
	reader := readerFunc(func(into []byte, from int64) (int, error) {
		if reads++; reads == 4 {
			defer cancel()
		}

		return bytes.NewReader(file).ReadAt(into, from)
	})

	_, err := modelview.Reader{}.Of(ctx, "part.stl", reader, int64(len(file)))
	if !errors.Is(err, context.Canceled) {
		t.Errorf("the answer is %v, want the work to end", err)
	}
}

type readerFunc func(into []byte, from int64) (int, error)

func (f readerFunc) ReadAt(into []byte, from int64) (int, error) { return f(into, from) }
