package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"

	"github.com/prusa3d/prusa-connect/sdk/wirerpc"

	"github.com/prusa3d/server-slicing/internal/fixture"
	"github.com/prusa3d/server-slicing/internal/jobs"
	"github.com/prusa3d/server-slicing/internal/presets"
	"github.com/prusa3d/server-slicing/internal/routes"
)

// A plate as the Slicing page writes it, sliced by a real PrusaSlicer 2 with
// a saved profile: each object keeps its own settings, its modifiers and
// support tools change the toolpaths, and the G-code labels every object so
// a printer can cancel one. SLICER_BINARY names a PrusaSlicer 2 executable
// already on this machine, such as the one inside PrusaSlicer.app.
func TestTheRealSlicerSlicesAPlateWithObjectSettings(t *testing.T) {
	binary := os.Getenv("SLICER_BINARY")
	if os.Getenv("SLICER_INTEGRATION") != "1" || binary == "" {
		t.Skip("set SLICER_INTEGRATION=1 and SLICER_BINARY to a PrusaSlicer 2 executable to run it")
	}

	profile := slicerDefaults(t, binary)
	config, err := json.Marshal(map[string]any{
		"local_binaries": []string{binary}, "github_releases": false, "timeout_minutes": 10,
		"stl_profiles": map[string]string{"plate": profile},
	})
	if err != nil {
		t.Fatal(err)
	}

	r := configuredRig(t, config, wirerpc.Grants{Data: t.TempDir()})
	eventually(t, "the slicer is listed", func() bool { return len(r.module.current().Slicers.Installed()) == 1 })

	page, err := os.ReadFile(filepath.Join("ui", "src", "plate", "testdata", "plate-objects.3mf"))
	if err != nil {
		t.Fatal(err)
	}

	plates := map[string][]byte{"infill": infillPlate(t), "supports": supportPlate(t), "page": page}
	if dir := os.Getenv("SLICER_PLATE_OUT"); dir != "" {
		for name, data := range plates {
			if err = os.WriteFile(filepath.Join(dir, name+".3mf"), data, 0o600); err != nil {
				t.Fatal(err)
			}
		}
	}

	gcode := map[string]map[string]objectToolpaths{}

	for name, data := range plates {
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

		gcode[name] = toolpaths(written)
		t.Logf("%s: objects %+v", name, done.Result.Objects)

		for object, held := range gcode[name] {
			t.Logf("%s / %s: %+v", name, object, held)
		}

		if len(done.Result.Objects) != len(gcode[name]) {
			t.Errorf("the %s plate reads %d objects, and the G-code labels %d",
				name, len(done.Result.Objects), len(gcode[name]))
		}
	}

	infill := gcode["infill"]
	sparse, dense := infill["Sparse"], infill["Dense"]

	switch {
	case sparse.labels == 0 || dense.labels == 0:
		t.Fatalf("the G-code labels Sparse %d times and Dense %d times, and it labels each object", sparse.labels,
			dense.labels)
	case dense.extruded["Internal infill"] < 2*sparse.extruded["Internal infill"]:
		t.Errorf("Dense, at 60 %%, has %.0f mm of infill, and Sparse, at 10 %%, %.0f mm",
			dense.extruded["Internal infill"], sparse.extruded["Internal infill"])
	case dense.extruded["Perimeter"] <= sparse.extruded["Perimeter"]:
		t.Errorf("the modifier gives Dense five walls on top, and it has %.0f mm of them to Sparse's %.0f mm",
			dense.extruded["Perimeter"], sparse.extruded["Perimeter"])
	case sparse.minX < 60 || sparse.maxX > 80 || dense.minX < 120 || dense.maxX > 140:
		t.Errorf("the objects print at X %.1f to %.1f and %.1f to %.1f, and the plate puts them at 60 to 80 "+
			"and 120 to 140", sparse.minX, sparse.maxX, dense.minX, dense.maxX)
	}

	supports := gcode["supports"]
	support := func(name string) float64 { return supports[name].extruded["Support material"] }

	// The page wrote this project from its own plate: the same two cubes,
	// and a tee with automatic supports and a blocker under its left arm.
	written := gcode["page"]

	switch {
	case written["Sparse"].labels == 0 || written["Dense"].labels == 0 || written["Tee"].labels == 0:
		t.Errorf("the page's project labels Sparse, Dense and Tee %d, %d and %d times",
			written["Sparse"].labels, written["Dense"].labels, written["Tee"].labels)
	case written["Dense"].extruded["Internal infill"] < 2*written["Sparse"].extruded["Internal infill"]:
		t.Errorf("in the page's project Dense has %.0f mm of infill and Sparse %.0f mm",
			written["Dense"].extruded["Internal infill"], written["Sparse"].extruded["Internal infill"])
	case written["Tee"].extruded["Support material"] <= 0 ||
		written["Tee"].extruded["Support material"] > 0.7*support("Plain"):
		t.Errorf("the page's tee, blocked under one arm, has %.0f mm of support to the plain tee's %.0f mm",
			written["Tee"].extruded["Support material"], support("Plain"))
	}

	switch {
	case support("Plain") <= 0:
		t.Error("the tee with supports on has no support material")
	case support("Blocked") > 0.7*support("Plain"):
		t.Errorf("the blocker under one arm leaves %.0f mm of support to the plain tee's %.0f mm",
			support("Blocked"), support("Plain"))
	case support("Enforced") <= 0:
		t.Error("the enforcer under one arm of a tee with automatic supports off made no support")
	case support("Enforced") > 0.7*support("Plain"):
		t.Errorf("the enforcer under one arm made %.0f mm of support, and the plain tee has %.0f mm under both",
			support("Enforced"), support("Plain"))
	}
}

// slicerDefaults is the slicer's own default config, which it writes with
// --save, made into a profile for a Marlin 2 printer that numbers its
// extrusion per move.
func slicerDefaults(t *testing.T, binary string) string {
	t.Helper()

	dir := t.TempDir()
	saved := filepath.Join(dir, "defaults.ini")

	if out, err := exec.CommandContext(t.Context(), binary, "--datadir", filepath.Join(dir, "datadir"),
		"--save", saved).CombinedOutput(); err != nil {
		t.Fatalf("%s --save: %v: %s", binary, err, out)
	}

	data, err := os.ReadFile(saved)
	if err != nil {
		t.Fatal(err)
	}

	changed := map[string]string{
		"gcode_flavor": "marlin2", "layer_height": "0.2", "use_relative_e_distances": "1",
		"layer_gcode": "G92 E0", "post_process": "", "output_filename_format": "",
	}

	var out strings.Builder

	for line := range strings.SplitSeq(string(data), "\n") {
		key, _, _ := strings.Cut(line, " = ")
		if value, found := changed[key]; found {
			line = key + " = " + value
		}

		out.WriteString(line + "\n")
	}

	return out.String()
}

// infillPlate is two cubes with their own infill. A modifier over the top
// half of Dense gives it five walls there.
func infillPlate(t *testing.T) []byte {
	t.Helper()

	cube := fixture.Box{Max: [3]float64{20, 20, 10}}

	return plateBytes(t, fixture.Plate{Objects: []fixture.Object{
		{Name: "Sparse", Solid: []fixture.Box{cube}, At: [2]float64{60, 100},
			Settings: map[string]string{"fill_density": "10%"}},
		{Name: "Dense", Solid: []fixture.Box{cube}, At: [2]float64{120, 100},
			Settings: map[string]string{"fill_density": "60%"},
			Volumes: []fixture.Volume{{Name: "Walls", Type: "ParameterModifier",
				Box:      fixture.Box{Min: [3]float64{-1, -1, 5}, Max: [3]float64{21, 21, 11}},
				Settings: map[string]string{"perimeters": "5"}}}},
	}})
}

// supportPlate is four tees, whose arms overhang 15 mm on each side of the
// stem. A blocker covers the space under the left arm of one, and an
// enforcer the space under the right arm of another, which has automatic
// supports off.
func supportPlate(t *testing.T) []byte {
	t.Helper()

	tee := func(name string, x float64, settings map[string]string, volumes ...fixture.Volume) fixture.Object {
		return fixture.Object{Name: name, At: [2]float64{x, 100}, Settings: settings, Volumes: volumes,
			Solid: []fixture.Box{
				{Min: [3]float64{15, 0, 0}, Max: [3]float64{25, 10, 20}},
				{Min: [3]float64{0, 0, 20}, Max: [3]float64{40, 10, 25}},
			}}
	}
	automatic := map[string]string{"support_material": "1", "support_material_auto": "1"}

	return plateBytes(t, fixture.Plate{Objects: []fixture.Object{
		tee("Plain", 10, automatic),
		tee("Blocked", 60, automatic, fixture.Volume{Name: "Blocker", Type: "SupportBlocker",
			Box: fixture.Box{Min: [3]float64{-5, -1, -1}, Max: [3]float64{16, 11, 22}}}),
		tee("Enforced", 110, map[string]string{"support_material": "1", "support_material_auto": "0"},
			fixture.Volume{Name: "Enforcer", Type: "SupportEnforcer",
				Box: fixture.Box{Min: [3]float64{26, -1, 0}, Max: [3]float64{41, 11, 21}}}),
		tee("None", 160, map[string]string{"support_material": "0"}),
	}})
}

func plateBytes(t *testing.T, plate fixture.Plate) []byte {
	t.Helper()

	data, err := plate.Bytes()
	if err != nil {
		t.Fatal(err)
	}

	return data
}

// objectToolpaths is what the G-code prints between the labels of one
// object: how often it is labelled, where it prints, the filament each
// feature takes, in millimetres of filament, where each feature extrudes in
// X, and the highest layer it extrudes on.
type objectToolpaths struct {
	labels             int
	minX, maxX         float64
	maxZ               float64
	extruded           map[string]float64
	kindMinX, kindMaxX map[string]float64
}

var (
	labelStart = regexp.MustCompile(`^M486 S(-?\d+)$`)
	labelName  = regexp.MustCompile(`^M486 A(.+)$`)
	axis       = regexp.MustCompile(` ([XYE])(-?[0-9.]+)`)
	height     = regexp.MustCompile(` Z(-?[0-9.]+)`)
)

// toolpaths reads a text G-code file with relative extrusion into the
// toolpaths of each object, by the names M486 A gives them. A move that only
// pushes filament back after a retraction counts for no feature.
func toolpaths(gcode []byte) map[string]objectToolpaths {
	names := map[int]string{}
	out := map[string]objectToolpaths{}
	object, kind := -1, ""
	declaring := -1
	z := 0.0

	scanner := bufio.NewScanner(bytes.NewReader(gcode))
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())

		if found := labelStart.FindStringSubmatch(line); found != nil {
			object, _ = strconv.Atoi(found[1])
			declaring = object

			if name, known := names[object]; known {
				held := out[name]
				held.labels++
				out[name] = held
			}

			continue
		}

		if found := labelName.FindStringSubmatch(line); found != nil && declaring >= 0 {
			names[declaring] = found[1]
			out[found[1]] = objectToolpaths{
				minX: 1e9, maxX: -1e9, extruded: map[string]float64{},
				kindMinX: map[string]float64{}, kindMaxX: map[string]float64{},
			}

			continue
		}

		if text, found := strings.CutPrefix(line, ";TYPE:"); found {
			kind = text

			continue
		}

		if found := height.FindStringSubmatch(line); found != nil && strings.HasPrefix(line, "G1 ") {
			z, _ = strconv.ParseFloat(found[1], 64)
		}

		name, known := names[object]
		if !known || !strings.HasPrefix(line, "G1 ") {
			continue
		}

		held := out[name]
		moved, hasX := false, false
		extruded, x := 0.0, 0.0

		for _, found := range axis.FindAllStringSubmatch(line, -1) {
			value, _ := strconv.ParseFloat(found[2], 64)

			switch found[1] {
			case "X":
				held.minX, held.maxX = min(held.minX, value), max(held.maxX, value)
				moved, hasX, x = true, true, value
			case "Y":
				moved = true
			case "E":
				extruded = value
			}
		}

		if moved && extruded > 0 {
			held.extruded[kind] += extruded
			held.maxZ = max(held.maxZ, z)
		}

		if hasX && extruded > 0 {
			if low, seen := held.kindMinX[kind]; !seen || x < low {
				held.kindMinX[kind] = x
			}

			if high, seen := held.kindMaxX[kind]; !seen || x > high {
				held.kindMaxX[kind] = x
			}
		}

		out[name] = held
	}

	return out
}

// A plate sliced by a real PrusaSlicer 2 with the presets of the vendor bundle
// it ships, and settings a person changed over them: an Advanced setting of
// the print and the filament's temperature. The G-code's config names the
// presets and carries every change. SLICER_BINARY names a PrusaSlicer 2
// executable that has its profiles beside it, such as the one inside
// PrusaSlicer.app.
func TestTheRealSlicerSlicesAPlateWithPresetsAndOverrides(t *testing.T) {
	binary := os.Getenv("SLICER_BINARY")
	if os.Getenv("SLICER_INTEGRATION") != "1" || binary == "" {
		t.Skip("set SLICER_INTEGRATION=1 and SLICER_BINARY to a PrusaSlicer 2 executable to run it")
	}

	config, err := json.Marshal(map[string]any{
		"local_binaries": []string{binary}, "github_releases": false, "timeout_minutes": 10,
	})
	if err != nil {
		t.Fatal(err)
	}

	r := configuredRig(t, config, wirerpc.Grants{Data: t.TempDir()})
	eventually(t, "the slicer is listed", func() bool { return len(r.module.current().Slicers.Installed()) == 1 })

	var listed routes.PresetList
	if status := r.as(t, alice, http.MethodGet, "/presets", nil, &listed); status != http.StatusOK ||
		listed.Vendor == nil {
		t.Fatalf("GET /presets answered %d %+v", status, listed)
	}

	const printer = "vendor:Original Prusa MK4S HF0.4 nozzle"

	var fits presets.Compatible
	if status := r.as(t, alice, http.MethodGet, "/presets/compatible?printer="+url.QueryEscape(printer), nil,
		&fits); status != http.StatusOK || fits.DefaultPrint == "" || fits.DefaultFilament == "" {
		t.Fatalf("GET /presets/compatible answered %d %+v", status, fits)
	}

	overrides := map[string]string{"external_perimeter_speed": "21", "fill_angle": "33", "temperature": "212"}
	body, err := json.Marshal(map[string]any{
		"source":    map[string]string{"storage": "shelf", "path": "plates/presets.3mf"},
		"format":    "gcode",
		"presets":   presets.Selection{Printer: printer, Print: fits.DefaultPrint, Filament: fits.DefaultFilament},
		"overrides": overrides,
	})
	if err != nil {
		t.Fatal(err)
	}

	r.host.Put("plates/presets.3mf", infillPlate(t))

	var job jobs.Job
	if status := r.as(t, alice, http.MethodPost, "/jobs", body, &job); status != http.StatusAccepted {
		t.Fatalf("the job answered %d", status)
	}

	done := r.waitJob(t, job.ID)
	if done.State != jobs.Done {
		t.Fatalf("the job ended as %s %+v", done.State, done.Error)
	}

	written, ok := r.host.File(done.Result.Path)
	if !ok {
		t.Fatal("the storage holds no G-code")
	}

	t.Logf("sliced by %s in %d ms, %d bytes: %q", done.Result.Slicer, done.Result.DurationMS, len(written),
		written[:min(len(written), 120)])

	want := []string{
		"; printer_settings_id = Original Prusa MK4S HF0.4 nozzle",
		"; print_settings_id = " + strings.TrimPrefix(fits.DefaultPrint, "vendor:"),
		"; external_perimeter_speed = 21",
		"; fill_angle = 33",
		"; temperature = 212",
		"; gcode_label_objects = firmware",
	}

	for _, line := range want {
		if !bytes.Contains(written, []byte(line+"\n")) {
			t.Errorf("the G-code's config lacks %q", line)
		}
	}

	if labels := toolpaths(written); labels["Sparse"].labels == 0 || labels["Dense"].labels == 0 {
		t.Errorf("the G-code labels %+v, and it labels both objects", labels)
	}
}
