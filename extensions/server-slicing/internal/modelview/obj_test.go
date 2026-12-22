package modelview_test

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"math"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/prusa3d/prusa-connect/sdk/fileapi"

	"github.com/prusa3d/server-slicing/internal/modelview"
)

// objBox is the box of [box] as an OBJ with a face of four corners for each
// side. corner writes the corner of a face for one of its eight points, which
// are counted from 0.
func objBox(corner func(at int) string) (points, faces string) {
	var out strings.Builder

	for at := range 8 {
		fmt.Fprintf(&out, "v %g %g %g\n", 10+float64(at&1)*60, -5+float64(at>>1&1)*40.25, float64(at>>2)*24)
	}

	points = out.String()

	out.Reset()

	for _, side := range [][4]int{{0, 2, 3, 1}, {4, 5, 7, 6}, {0, 1, 5, 4}, {2, 6, 7, 3}, {0, 4, 6, 2}, {1, 3, 7, 5}} {
		out.WriteString("f")

		for _, at := range side {
			out.WriteString(" " + corner(at))
		}

		out.WriteString("\n")
	}

	return points, out.String()
}

func TestEveryKindOfOBJIsRead(t *testing.T) {
	t.Parallel()

	fromStart := func(at int) string { return strconv.Itoa(at + 1) }
	points, faces := objBox(fromStart)
	_, fromEnd := objBox(func(at int) string { return strconv.Itoa(at - 8) })
	_, withNormals := objBox(func(at int) string { return fmt.Sprintf("%d//1", at+1) })
	_, withAll := objBox(func(at int) string { return fmt.Sprintf("%d/1/1", at+1) })
	want := pictureOf(t, describe(t, binarySTL("", box(10, -5, 0, 60, 40.25, 24))))

	for name, file := range map[string]string{
		"plain":                         points + faces,
		"counted from the end":          points + fromEnd,
		"with normals":                  "vn 0 0 1\n" + points + withNormals,
		"with textures and normals":     "mtllib part.mtl\nvt 0 0\nvn 0 0 1\no part\n" + points + "g side\nusemtl red\ns 1\n" + withAll,
		"faces before their points":     faces + points,
		"lines that end as on Windows":  strings.ReplaceAll("# made by a program\n\n"+points+faces, "\n", "\r\n"),
		"points with a colour":          strings.ReplaceAll(points, "\n", " 0.5 0.5 0.5\n") + faces,
		"a face over two lines":         points + strings.ReplaceAll(faces, "f 1 3", "f 1 \\\n 3"),
		"a comment that ends as a path": `# C:\parts\` + "\n" + points + faces,
		"a comment beside every line":   strings.ReplaceAll(points+faces, "\n", ` # C:\parts\`+"\n"),
		"a comment that ends a face":    points + strings.ReplaceAll(faces, "\n", " \\\n# the last corner\n"),
		"an edge and a point beside it": points + "v 900 900 900\nl 1 9\np 9\n" + faces,
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			answered := describeAs(t, modelview.Reader{}, "Part.OBJ", []byte(file))

			facts := []fileapi.Fact{
				{Key: "size", Label: "Size", Value: "60 × 40.3 × 24 mm"},
				{Key: "triangles", Label: "Triangles", Value: "12"},
			}
			if fmt.Sprint(answered.Facts) != fmt.Sprint(facts) {
				t.Errorf("the facts are %v, want %v", answered.Facts, facts)
			}

			mustMatch(t, want, pictureOf(t, answered))
		})
	}
}

// outline is one side of a flat part, standing up and facing the viewer, as
// one face. The points are (x, z).
func outline(points [][2]float64) string {
	var out strings.Builder

	for _, at := range points {
		fmt.Fprintf(&out, "v %g 0 %g\n", at[0], at[1])
	}

	out.WriteString("f")

	for at := range points {
		fmt.Fprintf(&out, " %d", at+1)
	}

	return out.String() + "\n"
}

// panels is the same side put together from upright rectangles: x, z, width
// and height.
func panels(rectangles ...[4]float32) []byte {
	var out []facet

	for _, one := range rectangles {
		x, z, wide, high := one[0], one[1], one[2], one[3]
		a, b, c, d := corner{x, 0, z}, corner{x + wide, 0, z}, corner{x + wide, 0, z + high}, corner{x, 0, z + high}
		out = append(out, facet{a, b, c}, facet{a, c, d})
	}

	return binarySTL("", out)
}

// A face may be hollow on one side. Fanned out from its first corner, it would
// cover what it leaves open.
func TestAHollowFaceLeavesItsOpenPartOpen(t *testing.T) {
	t.Parallel()

	// A comb with its teeth up: the open part between two teeth is 10 wide.
	comb := [][2]float64{
		{0, 0}, {50, 0}, {50, 40}, {40, 40}, {40, 10}, {30, 10},
		{30, 40}, {20, 40}, {20, 10}, {10, 10}, {10, 40}, {0, 40},
	}
	reversed := make([][2]float64, 0, len(comb))

	for at := range comb {
		reversed = append(reversed, comb[len(comb)-1-at])
	}

	upright := panels([4]float32{0, 0, 40, 10}, [4]float32{0, 10, 10, 30})
	teeth := panels(
		[4]float32{0, 0, 50, 10}, [4]float32{0, 10, 10, 30}, [4]float32{20, 10, 10, 30}, [4]float32{40, 10, 10, 30})
	arrow := binarySTL("", []facet{
		{{0, 0, 0}, {20, 0, 10}, {20, 0, 40}}, {{20, 0, 10}, {40, 0, 0}, {20, 0, 40}},
	})

	for name, held := range map[string]struct {
		face      [][2]float64
		want      []byte
		triangles int
	}{
		"an L":                       {[][2]float64{{0, 0}, {40, 0}, {40, 10}, {10, 10}, {10, 40}, {0, 40}}, upright, 4},
		"an arrow of four corners":   {[][2]float64{{0, 0}, {20, 10}, {40, 0}, {20, 40}}, arrow, 2},
		"an arrow that starts aside": {[][2]float64{{40, 0}, {20, 40}, {0, 0}, {20, 10}}, arrow, 2},
		"a comb":                     {comb, teeth, 10},
		"a comb seen from behind":    {reversed, teeth, 10},
		"a corner on a straight side": {[][2]float64{
			{0, 0}, {20, 0}, {40, 0}, {40, 10}, {10, 10}, {10, 40}, {0, 40}, {0, 20},
		}, upright, 6},
		// The way in to the hole and the way out are one line.
		"a hole cut from the edge": {[][2]float64{
			{0, 0}, {40, 0}, {40, 40}, {0, 40}, {0, 0}, {10, 10}, {10, 30}, {30, 30}, {30, 10}, {10, 10},
		}, panels(
			[4]float32{0, 0, 40, 10}, [4]float32{0, 30, 40, 10}, [4]float32{0, 10, 10, 20}, [4]float32{30, 10, 10, 20},
		), 8},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			answered := describeAs(t, modelview.Reader{}, "part.obj", []byte(outline(held.face)))
			if got := answered.Facts[1].Value; got != strconv.Itoa(held.triangles) {
				t.Errorf("the face has %s triangles, want %d", got, held.triangles)
			}

			mustMatch(t, pictureOf(t, describe(t, held.want)), pictureOf(t, answered))
		})
	}
}

// A face that crosses itself or covers nothing has no right picture. The rest
// of the part has.
func TestAFaceWithNoShapeStopsNothing(t *testing.T) {
	t.Parallel()

	points, faces := objBox(func(at int) string { return strconv.Itoa(at + 1) })

	for name, face := range map[string]string{
		"crossed":         "f 1 2 3 4\n",
		"one line":        "f 1 2 1 2 1\n",
		"one point":       "f 1 1 1 1\n",
		"two corners":     "f 1 2\n",
		"no corner":       "f\n",
		"crossed at five": "f 1 4 2 3 6\n",
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			answered := describeAs(t, modelview.Reader{}, "part.obj", []byte(points+face+faces))
			if got := answered.Facts[0].Value; got != "60 × 40.3 × 24 mm" {
				t.Errorf("the size is %s", got)
			}
		})
	}
}

func TestAFileThatIsNoOBJIsRefused(t *testing.T) {
	t.Parallel()

	const three = "v 0 0 0\nv 1 0 0\nv 0 0 1\n"

	for name, file := range map[string]string{
		"empty":                       "",
		"something else":              strings.Repeat("G1 X10 Y10\n", 40),
		"points alone":                three,
		"a point of two numbers":      "v 0 0\n" + three + "f 1 2 3\n",
		"a point that is no number":   "v 0 0 up\n" + three + "f 1 2 3\n",
		"a face of words":             three + "f one two three\n",
		"a corner past the last one":  three + "f 1 2 4\n",
		"a corner before the first":   three + "f -4 2 3\n",
		"the corner nought":           three + "f 0 1 2\n",
		"a line over the limit":       "v " + strings.Repeat("0", 2<<20),
		"a line that never ends":      strings.Repeat(strings.Repeat("0", 60_000)+"\\\n", 40),
		"places that are no place":    "v nan 0 0\nv 1 0 0\nv 0 0 1\nf 1 2 3\n",
		"an object file of a program": "\x64\x86\x02\x00" + strings.Repeat("\x00", 400),
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			_, err := modelview.Reader{}.Of(t.Context(), "part.obj", strings.NewReader(file), int64(len(file)))
			if !errors.Is(err, modelview.ErrNotOBJ) {
				t.Errorf("the answer is %v, want %v", err, modelview.ErrNotOBJ)
			}
		})
	}
}

func TestAnOBJPastTheLimitIsNotRead(t *testing.T) {
	t.Parallel()

	_, err := modelview.Reader{}.Of(t.Context(), "part.obj", failing{t}, modelview.MaxOBJBytes+1)
	if !errors.Is(err, modelview.ErrTooLarge) {
		t.Errorf("the answer is %v, want %v", err, modelview.ErrTooLarge)
	}
}

// One face of many corners is the most work a short file can ask for. The
// caller has given up, and the work ends with it.
func TestCuttingAFaceEndsWithTheCaller(t *testing.T) {
	t.Parallel()

	const count = 20_000

	// A spiral, where few corners can be cut off.
	points := make([][2]float64, 0, 2*count)
	for at := range count {
		angle := float64(at) / 50
		points = append(points, [2]float64{math.Cos(angle) * (10 + angle), math.Sin(angle) * (10 + angle)})
	}

	for at := range count {
		angle := float64(count-1-at) / 50
		points = append(points, [2]float64{math.Cos(angle) * (12 + angle), math.Sin(angle) * (12 + angle)})
	}

	file := []byte(outline(points))

	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()

	reads := 0
	reader := readerFunc(func(into []byte, from int64) (int, error) {
		// The last piece of the second pass holds the face.
		if from+int64(len(into)) >= int64(len(file)) {
			if reads++; reads == 2 {
				defer cancel()
			}
		}

		return bytes.NewReader(file).ReadAt(into, from)
	})

	started := time.Now()

	_, err := modelview.Reader{}.Of(ctx, "part.obj", reader, int64(len(file)))
	if !errors.Is(err, context.Canceled) {
		t.Errorf("the answer is %v, want the work to end", err)
	}

	// Cutting the whole face takes over ten seconds on a fast computer, and
	// what comes before it a small part of one.
	if took := time.Since(started); took > 5*time.Second {
		t.Errorf("the work ended after %s", took)
	}
}
