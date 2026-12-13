package main

import (
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"testing"

	"github.com/prusa3d/prusa-connect/sdk/wirerpc"
)

// A plate the Slicing page cut and mirrored, sliced by a real PrusaSlicer 2
// with a saved profile. The page wrote it in ui/src/plate/plate-edit.svelte.test.ts.
// A mirror is kept in the build item's transform and the painting stays on
// the triangles, so the support painted under the right arm of a tee prints
// under its left arm once the tee is mirrored. A frame with a hole cut level
// prints as two closed parts of the heights the cut made, which together take
// as much filament at 100 % infill as the frame whole. A cube cut on its
// diagonal and laid on the cut prints as a wedge of half its diagonal.
// SLICER_BINARY names a PrusaSlicer 2 executable.
func TestTheRealSlicerPrintsACutAndAMirroredPart(t *testing.T) {
	binary := os.Getenv("SLICER_BINARY")
	if os.Getenv("SLICER_INTEGRATION") != "1" || binary == "" {
		t.Skip("set SLICER_INTEGRATION=1 and SLICER_BINARY to a PrusaSlicer 2 executable to run it")
	}

	config, err := json.Marshal(map[string]any{
		"local_binaries": []string{binary}, "github_releases": false, "timeout_minutes": 10,
		"stl_profiles": map[string]string{"plate": slicerDefaults(t, binary)},
	})
	if err != nil {
		t.Fatal(err)
	}

	r := configuredRig(t, config, wirerpc.Grants{Data: t.TempDir()})
	eventually(t, "the slicer is listed", func() bool { return len(r.module.current().Slicers.Installed()) == 1 })

	page, err := os.ReadFile(filepath.Join("ui", "src", "plate", "testdata", "plate-edit.3mf"))
	if err != nil {
		t.Fatal(err)
	}

	written := sliceWithPlate(t, r, "edited", page)
	if dir := os.Getenv("SLICER_PLATE_OUT"); dir != "" {
		if err = os.WriteFile(filepath.Join(dir, "edited.gcode"), written, 0o600); err != nil {
			t.Fatal(err)
		}
	}

	paths := toolpaths(written)
	for name, held := range paths {
		t.Logf("%s: support %.0f mm at X %.1f to %.1f, %.0f mm in all, top layer at Z %.2f", name,
			held.extruded["Support material"], held.kindMinX["Support material"],
			held.kindMaxX["Support material"], total(held), held.maxZ)
	}

	// The tees stand at X 40 and 100, their arms 40 mm long. The brush was
	// 6 mm round at 13 mm right of each stem's middle, so the mirrored one
	// has it 13 mm left. PrusaSlicer grows support by a few millimetres.
	mirrored, plain := paths["Mirrored"], paths["Unmirrored"]

	switch {
	case mirrored.extruded["Support material"] <= 0:
		t.Error("the support painted on the mirrored tee made no support")
	case mirrored.kindMinX["Support material"] < 20-3 || mirrored.kindMaxX["Support material"] > 40:
		t.Errorf("the mirrored tee's support prints at X %.1f to %.1f, and its left arm is at 20 to 35",
			mirrored.kindMinX["Support material"], mirrored.kindMaxX["Support material"])
	case plain.extruded["Support material"] <= 0:
		t.Error("the support painted on the tee left as it was made no support")
	case plain.kindMinX["Support material"] < 100 || plain.kindMaxX["Support material"] > 120+3:
		t.Errorf("the tee left as it was has its support at X %.1f to %.1f, and its right arm is at 105 to 120",
			plain.kindMinX["Support material"], plain.kindMaxX["Support material"])
	}

	// A layer is at most 0.3 mm, so the top layer is within one of the top.
	near := func(name string, want float64) {
		if got := paths[name].maxZ; math.Abs(got-want) > 0.31 {
			t.Errorf("the top layer of %s is at Z %.2f, and the part is %.2f mm tall", name, got, want)
		}
	}

	near("Frame lower", 8)
	near("Frame upper", 12)
	near("Whole frame", 20)
	near("Wedge", 10*math.Sqrt2)

	halves := total(paths["Frame lower"]) + total(paths["Frame upper"])
	if whole := total(paths["Whole frame"]); whole <= 0 || math.Abs(halves-whole)/whole > 0.04 {
		t.Errorf("the two halves of the frame take %.0f mm of filament and the whole frame %.0f mm", halves, whole)
	}
}

// total is the filament an object takes, every feature together.
func total(held objectToolpaths) float64 {
	sum := 0.0
	for _, length := range held.extruded {
		sum += length
	}

	return sum
}
