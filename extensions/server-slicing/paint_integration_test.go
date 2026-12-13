package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"github.com/prusa3d/prusa-connect/sdk/wirerpc"

	"github.com/prusa3d/server-slicing/internal/fixture"
	"github.com/prusa3d/server-slicing/internal/jobs"
)

// A plate painted the way PrusaSlicer paints it, sliced by a real
// PrusaSlicer 2 with a saved profile. A support enforcer painted under one
// arm of a tee, with automatic supports off, makes support under that arm
// alone, and a seam enforcer painted on the middle of a side puts the seam of
// every layer there. SLICER_BINARY names a PrusaSlicer 2 executable.
func TestTheRealSlicerPrintsThePaintOfAPlate(t *testing.T) {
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

	written := sliceWithPlate(t, r, "painted", paintedPlate(t))
	if dir := os.Getenv("SLICER_PLATE_OUT"); dir != "" {
		if err = os.WriteFile(filepath.Join(dir, "painted.gcode"), written, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	paths := toolpaths(written)
	seams := seamsOf(written)

	for name, held := range paths {
		t.Logf("%s: %d labels, support %.0f mm at X %.1f to %.1f, %d seams", name, held.labels,
			held.extruded["Support material"], held.kindMinX["Support material"], held.kindMaxX["Support material"],
			len(seams[name]))
	}

	// The tees stand at X 10 and 60. The left arm of the painted one is at
	// X 10 to 25, the stem at 25 to 35 and the right arm at 35 to 50.
	// PrusaSlicer grows support by a few millimetres, so it wraps round the
	// stem's corners, and none of it reaches under the left arm.
	painted, plain := paths["Painted"], paths["Unpainted"]

	switch {
	case painted.extruded["Support material"] <= 0:
		t.Error("the support enforcer painted under the right arm made no support")
	case painted.kindMinX["Support material"] < 10+15+3 || painted.kindMaxX["Support material"] > 10+40+3:
		t.Errorf("the support under the painted right arm prints at X %.1f to %.1f, and the arm is at 35 to 50",
			painted.kindMinX["Support material"], painted.kindMaxX["Support material"])
	case plain.extruded["Support material"] > 0:
		t.Errorf("the tee with no paint and automatic supports off has %.0f mm of support",
			plain.extruded["Support material"])
	}

	// The blocks stand at X 110 and 160 and Y 100, 20 mm wide and 30 mm
	// deep. The seam enforcer covers Y 10 to 20 of the side at X 20.
	inStrip := func(name string, x float64) (int, int) {
		hits := 0

		for _, seam := range seams[name] {
			if seam[0] > x+20-0.5 && seam[0] < x+20+0.5 && seam[1] > 110-0.5 && seam[1] < 120+0.5 {
				hits++
			}
		}

		return hits, len(seams[name])
	}

	if hits, all := inStrip("Seamed", 110); all == 0 || hits < all*9/10 {
		t.Errorf("%d of %d seams of the painted block are on the painted strip", hits, all)
	}

	if hits, all := inStrip("Unseamed", 160); all == 0 || hits > all/10 {
		t.Errorf("%d of %d seams of the block with no paint are on the strip, and the seam goes elsewhere", hits, all)
	}

	pagePaint(t, r)
}

// pagePaint slices the painted plate the Slicing page wrote with its own
// brush (ui/src/plate/plate-paint.svelte.test.ts): a sphere of 6 mm under the
// right arm of a tee, whose triangles the brush split, and a sphere of 4 mm on
// the middle of a block's side.
func pagePaint(t *testing.T, r rig) {
	t.Helper()

	page, err := os.ReadFile(filepath.Join("ui", "src", "plate", "testdata", "plate-paint.3mf"))
	if err != nil {
		t.Fatal(err)
	}

	written := sliceWithPlate(t, r, "page-paint", page)
	if dir := os.Getenv("SLICER_PLATE_OUT"); dir != "" {
		if err = os.WriteFile(filepath.Join(dir, "page-paint.gcode"), written, 0o600); err != nil {
			t.Fatal(err)
		}
	}

	paths := toolpaths(written)
	seams := seamsOf(written)

	for name, held := range paths {
		t.Logf("page %s: support %.0f mm at X %.1f to %.1f, %d seams", name, held.extruded["Support material"],
			held.kindMinX["Support material"], held.kindMaxX["Support material"], len(seams[name]))
	}

	// The tee stands at X 20 to 60, its stem at 35 to 45 and its right arm at
	// 45 to 60. The brush is round, 6 mm across from X 53.
	painted, plain := paths["Painted"], paths["Unpainted"]

	switch {
	case painted.extruded["Support material"] <= 0:
		t.Error("the support enforcer the page painted made no support")
	case painted.kindMinX["Support material"] < 40 || painted.kindMaxX["Support material"] > 63:
		t.Errorf("the support the page painted prints at X %.1f to %.1f, and the brush is at 47 to 59",
			painted.kindMinX["Support material"], painted.kindMaxX["Support material"])
	case plain.extruded["Support material"] > 0:
		t.Errorf("the tee the page left unpainted has %.0f mm of support", plain.extruded["Support material"])
	}

	// The brush is on the side at X 160, from Y 96 to 104 and Z 1 to 9.
	count := func(name string, x float64) (int, int) {
		hits := 0

		for _, seam := range seams[name] {
			if seam[0] > x-0.6 && seam[0] < x+0.6 && seam[1] > 95 && seam[1] < 105 {
				hits++
			}
		}

		return hits, len(seams[name])
	}

	seamed, seamedAll := count("Seamed", 160)
	unseamed, unseamedAll := count("Unseamed", 190)
	t.Logf("page seams on the brush: Seamed %d of %d, Unseamed %d of %d", seamed, seamedAll, unseamed, unseamedAll)

	if hits, all := seamed, seamedAll; all == 0 || hits < all*3/4 {
		t.Errorf("%d of %d seams of the block the page painted are on the brush", hits, all)
	}

	if hits, all := unseamed, unseamedAll; all == 0 || hits > all/10 {
		t.Errorf("%d of %d seams of the block the page left unpainted are on the same place", hits, all)
	}
}

// paintedPlate is two tees with automatic supports off, one painted with a
// support enforcer under its right arm, and two blocks, one painted with a
// seam enforcer on the middle third of its side at X 20.
func paintedPlate(t *testing.T) []byte {
	t.Helper()

	manual := map[string]string{"support_material": "1", "support_material_auto": "0"}
	tee := func(name string, x float64, paint map[int]string) fixture.Object {
		// The stem, the left arm, the middle over the stem and the right arm,
		// so the right arm's bottom is triangles 36 and 37.
		return fixture.Object{Name: name, At: [2]float64{x, 100}, Settings: manual, Paint: paint,
			Solid: []fixture.Box{
				{Min: [3]float64{15, 0, 0}, Max: [3]float64{25, 10, 20}},
				{Min: [3]float64{0, 0, 20}, Max: [3]float64{15, 10, 25}},
				{Min: [3]float64{15, 0, 20}, Max: [3]float64{25, 10, 25}},
				{Min: [3]float64{25, 0, 20}, Max: [3]float64{40, 10, 25}},
			}}
	}
	block := func(name string, x float64, paint map[int]string) fixture.Object {
		// Three blocks side by side in Y, so the +X side of the middle one is
		// triangles 22 and 23.
		return fixture.Object{Name: name, At: [2]float64{x, 100}, Paint: paint,
			Solid: []fixture.Box{
				{Min: [3]float64{0, 0, 0}, Max: [3]float64{20, 10, 10}},
				{Min: [3]float64{0, 10, 0}, Max: [3]float64{20, 20, 10}},
				{Min: [3]float64{0, 20, 0}, Max: [3]float64{20, 30, 10}},
			}}
	}

	const enforcer, seam = `slic3rpe:custom_supports="4"`, `slic3rpe:custom_seam="4"`

	return plateBytes(t, fixture.Plate{Objects: []fixture.Object{
		tee("Painted", 10, map[int]string{36: enforcer, 37: enforcer}),
		tee("Unpainted", 60, nil),
		block("Seamed", 110, map[int]string{22: seam, 23: seam}),
		block("Unseamed", 160, nil),
	}})
}

// sliceWithPlate slices a project with the saved profile "plate" and answers
// the G-code.
func sliceWithPlate(t *testing.T, r rig, name string, data []byte) []byte {
	t.Helper()

	r.host.Put("plates/"+name+".3mf", data)

	var job jobs.Job
	if status := r.as(t, alice, http.MethodPost, "/jobs", []byte(
		`{"source":{"storage":"shelf","path":"plates/`+name+`.3mf"},"profile":"plate","format":"gcode"}`,
	), &job); status != http.StatusAccepted {
		t.Fatalf("the %s plate answered %d", name, status)
	}

	done := r.waitJob(t, job.ID)
	if done.State != jobs.Done {
		t.Fatalf("the %s plate ended as %s %+v", name, done.State, done.Error)
	}

	written, ok := r.host.File(done.Result.Path)
	if !ok {
		t.Fatalf("the storage holds no G-code for the %s plate", name)
	}

	return written
}

// seamsOf reads where each external perimeter starts, by object name: the
// place the first extruding move after ";TYPE:External perimeter" starts
// from.
func seamsOf(gcode []byte) map[string][][2]float64 {
	names := map[int]string{}
	out := map[string][][2]float64{}
	object, declaring := -1, -1
	x, y := 0.0, 0.0
	waiting := false

	scanner := bufio.NewScanner(bytes.NewReader(gcode))
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())

		if found := labelStart.FindStringSubmatch(line); found != nil {
			object, _ = strconv.Atoi(found[1])
			declaring = object

			continue
		}

		if found := labelName.FindStringSubmatch(line); found != nil && declaring >= 0 {
			names[declaring] = found[1]

			continue
		}

		if kind, found := strings.CutPrefix(line, ";TYPE:"); found {
			waiting = kind == "External perimeter"

			continue
		}

		if !strings.HasPrefix(line, "G1 ") && !strings.HasPrefix(line, "G0 ") {
			continue
		}

		nextX, nextY, extruded := x, y, 0.0

		for _, found := range axis.FindAllStringSubmatch(line, -1) {
			value, _ := strconv.ParseFloat(found[2], 64)

			switch found[1] {
			case "X":
				nextX = value
			case "Y":
				nextY = value
			case "E":
				extruded = value
			}
		}

		if waiting && extruded > 0 && (nextX != x || nextY != y) {
			if name, known := names[object]; known {
				out[name] = append(out[name], [2]float64{x, y})
			}

			waiting = false
		}

		x, y = nextX, nextY
	}

	return out
}
