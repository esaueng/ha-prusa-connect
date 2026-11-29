package fixture_test

import (
	"bytes"
	"os"
	"slices"
	"testing"

	"github.com/prusa3d/server-slicing/internal/fixture"
)

// gateProjects are the projects scripts/check.sh slices on a demo server,
// with the stand-in slicer, by file name under testdata. three-cubes has two
// cubes on bed 0 and one on bed 1. slow-cubes prints its progress over three
// seconds, and hang-cubes runs until it is canceled. pictured-cubes carries
// the pictures of its plate, as the Slicing page stores them.
var gateProjects = map[string]fixture.Project{
	"three-cubes.3mf": {
		At:       [][2]float64{{100, 100}, {fixture.Bed1X + 100, 100}, {130, 100}},
		Settings: fixture.Bed200,
		Mode:     "binary",
	},
	"slow-cubes.3mf": {At: [][2]float64{{100, 100}, {130, 100}}, Settings: fixture.Bed200, Mode: "slow"},
	"hang-cubes.3mf": {At: [][2]float64{{100, 100}, {130, 100}}, Settings: fixture.Bed200, Mode: "hang"},
	"pictured-cubes.3mf": {
		At:       [][2]float64{{100, 100}, {130, 100}},
		Settings: append(slices.Clone(fixture.Bed200), "thumbnails = 16x16/QOI, 313x173/QOI, 440x240/QOI, 300x300/PNG"),
		Mode:     "binary",
		Pictures: [][2]int{{16, 16}, {313, 173}, {440, 240}, {300, 300}},
	},
}

// The committed files are the ones the fixture writes, so a change to the
// fixture is a change to the files the gate slices. SLICER_WRITE_FIXTURE=1
// writes them again.
func TestTheGateProjectIsTheFixture(t *testing.T) {
	t.Parallel()

	for name, project := range gateProjects {
		want, err := project.Bytes()
		if err != nil {
			t.Fatal(err)
		}

		path := "../../testdata/" + name

		if os.Getenv("SLICER_WRITE_FIXTURE") == "1" {
			if err = os.WriteFile(path, want, 0o600); err != nil {
				t.Fatal(err)
			}
		}

		held, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}

		if !bytes.Equal(held, want) {
			t.Errorf("testdata/%s is not what the fixture writes. Run with SLICER_WRITE_FIXTURE=1", name)
		}
	}
}
