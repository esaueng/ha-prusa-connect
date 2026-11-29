package threemf

import (
	"archive/zip"
	"encoding/json"
	"errors"
	"io"
	"os"
	"regexp"
	"slices"
	"strings"
	"testing"
)

// goldenPaint is what testdata/paint/make.sh wrote beside each project:
// the strokes, and the leaf triangles PrusaSlicer's TriangleSelector ended
// with for each state.
type goldenPaint struct {
	Layers []struct {
		Name   string                     `json:"name"`
		Leaves map[string][][3][3]float64 `json:"leaves"`
	} `json:"layers"`
}

var paintAttr = regexp.MustCompile(`slic3rpe:(custom_supports|custom_seam)="([^"]*)"`)

// goldenAttributes reads the painted triangles of a project PrusaSlicer
// 2.9.2 wrote, attribute by attribute.
func goldenAttributes(t *testing.T, name string) map[string][]string {
	t.Helper()

	archive, err := zip.OpenReader("testdata/paint/prusaslicer-2.9.2-paint-" + name + ".3mf")
	if err != nil {
		t.Fatal(err)
	}

	defer func() { _ = archive.Close() }()

	file, err := archive.Open("3D/3dmodel.model")
	if err != nil {
		t.Fatal(err)
	}

	model, err := io.ReadAll(file)
	if err != nil {
		t.Fatal(err)
	}

	out := map[string][]string{}
	for _, match := range paintAttr.FindAllStringSubmatch(string(model), -1) {
		out[match[1]] = append(out[match[1]], match[2])
	}

	return out
}

func leavesOf(node *paintNode, counts map[int]int) {
	if node.sides == 0 {
		counts[node.state]++

		return
	}

	for _, child := range node.children {
		leavesOf(child, counts)
	}
}

// Every triangle PrusaSlicer painted reads, writes back to the same digits,
// and has as many leaves of each state as TriangleSelector kept.
func TestPaintOfPrusaSlicerReadsAndWritesBackTheSame(t *testing.T) {
	t.Parallel()

	for _, name := range []string{"box", "ball"} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			data, err := os.ReadFile("testdata/paint/paint-" + name + ".json")
			if err != nil {
				t.Fatal(err)
			}

			var golden goldenPaint
			if err = json.Unmarshal(data, &golden); err != nil {
				t.Fatal(err)
			}

			attrs := goldenAttributes(t, name)

			for _, layer := range golden.Layers {
				attr := "custom_" + layer.Name
				if len(attrs[attr]) == 0 {
					t.Fatalf("the project has no %s", attr)
				}

				counts := map[int]int{}

				for _, text := range attrs[attr] {
					tree, decodeErr := decodePaintTree(text)
					if decodeErr != nil {
						t.Fatalf("%s %q does not read: %v", attr, text, decodeErr)
					}

					if back := encodePaintTree(tree); back != text {
						t.Fatalf("%s %q writes back as %q", attr, text, back)
					}

					leavesOf(tree, counts)
				}

				for _, state := range []int{1, 2} {
					want := len(layer.Leaves[string(rune('0'+state))])
					if counts[state] != want {
						t.Errorf("%s has %d leaves of state %d, and PrusaSlicer kept %d",
							attr, counts[state], state, want)
					}
				}
			}
		})
	}
}

func TestPaintTextRefusesWhatPrusaSlicerMisreads(t *testing.T) {
	t.Parallel()

	cases := []struct {
		name, text string
		want       error
	}{
		{"a lower-case digit", "00a", errPaintDigit},
		{"a character that is no digit", "4 ", errPaintDigit},
		{"a side three", "00D", errPaintSide},
		{"three sides split from side one", "00007", errPaintSide},
		{"a state above blocking", "C", errPaintState},
		{"a split with no children", "1", errPaintShort},
		{"a split with one child of two", "41", errPaintShort},
		{"a digit after the last triangle", "44", errPaintTrailing},
		{"longer than the limit", strings.Repeat("0", maxPaintText) + "1", errPaintLong},
	}

	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()

			if err := checkPaintText(c.text); !errors.Is(err, c.want) {
				t.Fatalf("checkPaintText(%.20q) = %v, and it is %v", c.text, err, c.want)
			}
		})
	}
}

func TestPaintTextTakesEachShapeOfSplit(t *testing.T) {
	t.Parallel()

	for _, text := range []string{
		"4", "8", "0",
		"481", "405", // one side split, on side 0 and on side 1
		"4086", "480A", // two sides split, keeping side 1 and side 2
		"84483", // three sides split
		// 65 splits inside each other, which PrusaSlicer 2.9.6 saves again
		// as it read them.
		strings.Repeat("0", 66) + strings.Repeat("1", 65),
	} {
		if err := checkPaintText(text); err != nil {
			t.Errorf("checkPaintText(%.20q) = %v", text, err)
		}

		tree, err := decodePaintTree(text)
		if err != nil {
			t.Fatalf("decodePaintTree(%.20q) = %v", text, err)
		}

		if back := encodePaintTree(tree); back != text {
			t.Errorf("%.20q writes back as %.20q", text, back)
		}
	}
}

// fullSplit is a triangle split on three sides at every level down to depth,
// with every leaf enforcing support, as get_triangle_as_string writes it.
func fullSplit(depth int) string {
	var nibbles []byte

	var write func(int)

	write = func(level int) {
		if level == depth {
			nibbles = append(nibbles, '4')

			return
		}

		nibbles = append(nibbles, '3')
		for range 4 {
			write(level + 1)
		}
	}

	write(0)
	slices.Reverse(nibbles)

	return string(nibbles)
}

// PrusaSlicer bounds neither the depth nor the length of a painting. It saves
// again a triangle split 65 times inside itself, and one of 1,398,101
// digits, as it read them. The check takes both, and a length only far above
// any project's.
func TestPaintTextTakesWhatPrusaSlicerSavesAgain(t *testing.T) {
	t.Parallel()

	long := fullSplit(10)
	if len(long) != 1_398_101 {
		t.Fatalf("the full split of depth 10 has %d digits", len(long))
	}

	for name, text := range map[string]string{
		"65 splits deep":   strings.Repeat("0", 66) + strings.Repeat("1", 65),
		"1,398,101 digits": long,
		"200 splits deep":  strings.Repeat("0", 201) + strings.Repeat("1", 200),
	} {
		if err := checkPaintText(text); err != nil {
			t.Errorf("%s: checkPaintText = %v", name, err)
		}
	}

	if err := checkPaintText(strings.Repeat("0", maxPaintText) + "1"); !errors.Is(err, errPaintLong) {
		t.Errorf("a painting of %d digits reads, and the cap is %d: %v", maxPaintText+1, maxPaintText, err)
	}
}
