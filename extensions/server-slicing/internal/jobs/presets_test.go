package jobs_test

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/prusa3d/server-slicing/internal/install"
	"github.com/prusa3d/server-slicing/internal/jobs"
	"github.com/prusa3d/server-slicing/internal/presets"
	"github.com/prusa3d/server-slicing/internal/runner"
	"github.com/prusa3d/server-slicing/internal/settings"
)

// withBundle installs the stand-in slicer as a build that ships the test
// vendor bundle of internal/presets beside it.
func withBundle(t *testing.T, versions ...string) (slicers, *presets.Library) {
	t.Helper()

	installed := stand(t, versions...)
	dir := t.TempDir()

	script, err := os.ReadFile(installed.list[0].Binary)
	if err != nil {
		t.Fatal(err)
	}

	bundle, err := os.ReadFile(filepath.Join("..", "presets", "testdata", "bundle.ini"))
	if err != nil {
		t.Fatal(err)
	}

	binary := filepath.Join(dir, "prusa-slicer")
	profiles := filepath.Join(dir, "resources", "profiles")

	if err = os.MkdirAll(profiles, 0o750); err != nil {
		t.Fatal(err)
	}

	if err = os.WriteFile(binary, script, 0o700); err != nil {
		t.Fatal(err)
	}

	if err = os.WriteFile(filepath.Join(profiles, presets.VendorFile), bundle, 0o600); err != nil {
		t.Fatal(err)
	}

	for i := range installed.list {
		installed.list[i].Binary = binary
	}

	return installed, &presets.Library{Dir: filepath.Join(dir, "bundles")}
}

// configRun answers a G-code that labels the named objects and sends the
// config the slicer read.
func configRun(configs chan<- string, names ...string) jobs.RunFunc {
	return func(_ context.Context, spec runner.Spec, _ runner.Progress) (runner.Result, error) {
		config, err := os.ReadFile(spec.Config)
		if err != nil {
			return runner.Result{}, err
		}

		configs <- string(config)

		return labelledGcode(spec, names...)
	}
}

func configLines(config string) map[string]string {
	out := map[string]string{}

	for line := range strings.SplitSeq(config, "\n") {
		if key, value, found := strings.Cut(line, " = "); found {
			out[key] = value
		}
	}

	return out
}

var onePresets = presets.Selection{ //nolint:gochecknoglobals // a fixed selection of the test bundle.
	Printer: "vendor:Test One 0.4 nozzle", Print: "vendor:0.20mm NORMAL @ONE", Filament: "vendor:Test PLA @ONE",
}

func TestAJobWithPresetsIsSlicedWithThemAndItsOverrides(t *testing.T) {
	t.Parallel()

	installed, library := withBundle(t, "3.0.0", "2.9.6")
	configs := make(chan string, 2)
	w := setUp(t, jobs.Deps{Slicers: installed, Bundles: library, Run: configRun(configs, "Sparse", "Dense")})
	w.shelf.put("box.stl", []byte("solid test\nendsolid test\n"))
	w.shelf.put("plate.3mf", twoObjects(t, nil))
	w.manager.Start(t.Context())

	overrides := map[string]string{"fill_density": "25%", "temperature": "205", "skirts": "2"}

	for _, source := range []string{"box.stl", "plate.3mf"} {
		selection := onePresets

		queued, err := w.manager.Submit(t.Context(), jobs.Request{
			By: alice, Source: jobs.Source{Storage: "shelf", Path: source}, Presets: &selection, Overrides: overrides,
		})
		if err != nil {
			t.Fatal(err)
		}

		// The presets were checked against the bundle of 2.9.6, so the job
		// is sliced by it.
		if queued.Slicer != "2.9.6" {
			t.Errorf("the job is sliced by %q, and its presets are those of 2.9.6", queued.Slicer)
		}

		done := w.wait(t, queued.ID)
		if done.State != jobs.Done || *done.Presets != onePresets || done.Overrides["fill_density"] != "25%" {
			t.Fatalf("the job of %s ended as %s %+v", source, done.State, done.Error)
		}

		config := configLines(<-configs)

		want := map[string]string{
			"print_settings_id": "0.20mm NORMAL @ONE", "printer_settings_id": "Test One 0.4 nozzle",
			"filament_settings_id": `"Test PLA @ONE"`, "fill_density": "25%", "temperature": "205", "skirts": "2",
			"perimeters": "4", "start_gcode": "G28 ; home",
		}
		if source == "plate.3mf" {
			want["gcode_label_objects"] = "firmware"
		}

		for key, value := range want {
			if config[key] != value {
				t.Errorf("%s: the slicer read %s = %q, and the job sets %q", source, key, config[key], value)
			}
		}

		if _, found := config["post_process"]; found {
			t.Errorf("%s: the slicer read the printer preset's post_process", source)
		}
	}
}

func TestAJobWithPresetsThatDoNotFitIsRefused(t *testing.T) {
	t.Parallel()

	installed, library := withBundle(t, "2.9.6")
	w := setUp(t, jobs.Deps{
		Slicers: installed, Bundles: library, STLProfiles: map[string]string{"petg": "filament_type = PETG\n"},
	})
	w.shelf.put("box.stl", []byte("solid test\nendsolid test\n"))

	infill := 20
	draft := onePresets
	draft.Print = "vendor:0.30mm DRAFT @ONE 0.6"

	cases := []struct {
		name    string
		request jobs.Request
		want    string
	}{
		{"a print of another printer", jobs.Request{Presets: &draft}, "does not fit the printer"},
		{"start G-code", jobs.Request{Presets: &onePresets, Overrides: map[string]string{"start_gcode": "M104 S0"}},
			"start_gcode is a setting of the printer preset"},
		{"a script", jobs.Request{Presets: &onePresets, Overrides: map[string]string{"post_process": "/bin/sh"}},
			"post_process is a setting this module does not let a job change"},
		{"a value out of bounds", jobs.Request{Presets: &onePresets, Overrides: map[string]string{"perimeters": "-2"}},
			"perimeters is from 0"},
		{"presets with a saved profile", jobs.Request{Presets: &onePresets, Profile: "petg"}, "never both"},
		{"presets with settings", jobs.Request{Presets: &onePresets,
			Settings: &settings.PrintSettings{InfillPercent: &infill}}, "never both"},
		{"overrides with a saved profile", jobs.Request{Profile: "petg",
			Overrides: map[string]string{"fill_density": "20%"}}, "overrides change presets"},
	}

	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()

			request := c.request
			request.By, request.Source = alice, jobs.Source{Storage: "shelf", Path: "box.stl"}

			_, err := w.manager.Submit(t.Context(), request)

			var refusal *jobs.RefusalError
			if !errors.As(err, &refusal) || refusal.Code != jobs.CodeInvalid ||
				!strings.Contains(refusal.Message, c.want) {
				t.Fatalf("Submit = %v, and it refuses with %s and %q", err, jobs.CodeInvalid, c.want)
			}

			// The message is the reason alone, without the words of the
			// errors it was made from.
			if strings.Contains(refusal.Message, "do not fit:") || strings.Contains(refusal.Message, "reads there") {
				t.Errorf("the message %q repeats the words of the errors it was made from", refusal.Message)
			}
		})
	}
}

func TestPresetsOfASlicerWithNoBundleAreTheSavedProfiles(t *testing.T) {
	t.Parallel()

	w := setUp(t, jobs.Deps{
		Slicers:     stand(t, "2.9.6"),
		Bundles:     &presets.Library{Dir: t.TempDir()},
		STLProfiles: map[string]string{"petg": "filament_type = PETG\nnozzle_diameter = 0.4\n"},
	})

	offer, err := w.manager.Presets(t.Context(), "")
	if err != nil {
		t.Fatal(err)
	}

	if offer.Slicer != "2.9.6" || offer.Problem == "" || offer.Catalog.Bundle() != nil {
		t.Fatalf("the offer is %+v", offer)
	}

	if printers := offer.Catalog.Printers(); len(printers) != 1 || printers[0].ID != "profile:petg" {
		t.Fatalf("the printers are %+v, and the saved profile is the one there is", printers)
	}

	// A slicer that reads the INI config is needed for presets at all.
	none := setUp(t, jobs.Deps{Slicers: slicers{list: []install.Slicer{}}})
	if _, err = none.manager.Presets(t.Context(), ""); err == nil {
		t.Fatal("a server with no PrusaSlicer 2 offered presets")
	}
}
