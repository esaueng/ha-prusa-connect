package presets_test

import (
	"errors"
	"maps"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/prusa3d/server-slicing/internal/presets"
	"github.com/prusa3d/server-slicing/internal/thumbnails"
)

func testBundle(t *testing.T) *presets.Bundle {
	t.Helper()

	file, err := os.Open(filepath.Join("testdata", "bundle.ini"))
	if err != nil {
		t.Fatal(err)
	}

	t.Cleanup(func() { _ = file.Close() })

	bundle, err := presets.Parse(file, "Test")
	if err != nil {
		t.Fatal(err)
	}

	return bundle
}

func TestParseReadsTheVendorTheModelsAndThePresets(t *testing.T) {
	t.Parallel()

	bundle := testBundle(t)

	if bundle.Vendor != "Test Vendor" || bundle.Version != "1.2.3" {
		t.Errorf("the vendor is %q %q", bundle.Vendor, bundle.Version)
	}

	if got := bundle.Models["ONE"].Variants; !slices.Equal(got, []string{"0.4", "0.6"}) {
		t.Errorf("the variants of ONE are %q", got)
	}

	// A preset whose name starts with * is a building block, never offered.
	want := []string{"0.20mm NORMAL @ONE", "0.30mm DRAFT @ONE 0.6", "0.20mm NORMAL @TWO", "0.10mm DETAIL @ONE"}
	if got := bundle.Names(presets.Print); !slices.Equal(got, want) {
		t.Errorf("the prints are %q, and the file offers %q", got, want)
	}
}

func TestInheritanceAppliesTheParentsInOrderAndThePresetLast(t *testing.T) {
	t.Parallel()

	bundle := testBundle(t)

	cases := []struct {
		preset, key, want string
	}{
		// *common* sets 2, *fast* 3 and *strong* 4: the last parent wins.
		{"0.20mm NORMAL @ONE", "perimeters", "4"},
		{"0.20mm NORMAL @ONE", "fill_density", "40%"},
		{"0.20mm NORMAL @ONE", "travel_speed", "200"},
		{"0.20mm NORMAL @ONE", "layer_height", "0.2"},
		// The preset's own value wins over every parent.
		{"0.20mm NORMAL @ONE", "compatible_printers_condition",
			"printer_notes=~/.*PRINTER_MODEL_ONE.*/ and nozzle_diameter[0]==0.4"},
		// A preset may inherit from one that is offered.
		{"0.10mm DETAIL @ONE", "layer_height", "0.1"},
		{"0.10mm DETAIL @ONE", "perimeters", "4"},
	}

	for _, c := range cases {
		got, found := bundle.Value(presets.Print, c.preset, c.key)
		if !found || got != c.want {
			t.Errorf("%s of %s is %q, %v, and it inherits %q", c.key, c.preset, got, found, c.want)
		}

		if config := bundle.Config(presets.Print, c.preset); config[c.key] != c.want {
			t.Errorf("Config of %s holds %s = %q, and Value answers %q", c.preset, c.key, config[c.key], c.want)
		}
	}

	if _, found := bundle.Config(presets.Print, "0.10mm DETAIL @ONE")["inherits"]; found {
		t.Error("the resolved config keeps inherits")
	}
}

func TestParseRefusesABundlePrusaSlicerRefuses(t *testing.T) {
	t.Parallel()

	cases := map[string]string{
		"a missing parent": "[print:A]\ninherits = *nowhere*\n",
		"a loop":           "[print:*a*]\ninherits = *b*\n[print:*b*]\ninherits = *a*\n[print:A]\ninherits = *a*\n",
		"itself":           "[print:A]\ninherits = A\n",
		"a broken list":    "[print:*a*]\n[print:A]\ninherits = \"*a*\n",
	}

	for name, text := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			if _, err := presets.Parse(strings.NewReader(text), "Test"); !errors.Is(err, presets.ErrBundle) {
				t.Fatalf("Parse = %v, and it refuses the bundle", err)
			}
		})
	}
}

func ids[T any](items []T, id func(T) string) []string {
	out := make([]string, 0, len(items))
	for _, item := range items {
		out = append(out, id(item))
	}

	return out
}

func TestCompatibleListsWhatFitsAPrinter(t *testing.T) {
	t.Parallel()

	catalog := presets.NewCatalog(testBundle(t), nil)

	// Test Three is of a model the bundle does not describe.
	printers := ids(catalog.Printers(), func(p presets.PrinterPreset) string { return p.ID })
	if want := []string{
		"vendor:Test One 0.4 nozzle",
		"vendor:Test One 0.6 nozzle",
		"vendor:Test Two 0.4 nozzle",
	}; !slices.Equal(
		printers,
		want,
	) {
		t.Fatalf("the printers are %q, and the bundle offers %q", printers, want)
	}

	cases := []struct {
		printer   string
		prints    []string
		filaments []string
		notWith   map[string][]string
		quality   string
		filament  string
	}{
		{
			printer: "vendor:Test One 0.4 nozzle",
			prints:  []string{"vendor:0.20mm NORMAL @ONE", "vendor:0.10mm DETAIL @ONE"},
			// Test Broken names a setting no printer has, so the module
			// cannot evaluate it and offers it nowhere. Test Listed names its
			// printers, and the list wins over its condition. A doubled
			// nozzle is 0.8 on this printer, as PlaceholderParser counts.
			filaments: []string{
				"vendor:Test PLA @ONE",
				"vendor:Test PLA Fine @ONE",
				"vendor:Test PETG",
				"vendor:Test Doubled Fits",
			},
			notWith:  map[string][]string{"vendor:Test PLA Fine @ONE": {"vendor:0.20mm NORMAL @ONE"}},
			quality:  "vendor:0.20mm NORMAL @ONE",
			filament: "vendor:Test PLA @ONE",
		},
		{
			printer: "vendor:Test One 0.6 nozzle",
			prints:  []string{"vendor:0.30mm DRAFT @ONE 0.6"},
			// Test PLA Fine fits the printer and none of its prints.
			filaments: []string{"vendor:Test PETG"},
			quality:   "vendor:0.30mm DRAFT @ONE 0.6",
			filament:  "vendor:Test PETG",
		},
		{
			printer:   "vendor:Test Two 0.4 nozzle",
			prints:    []string{"vendor:0.20mm NORMAL @TWO"},
			filaments: []string{"vendor:Test PETG", "vendor:Test Listed"},
			quality:   "vendor:0.20mm NORMAL @TWO",
			filament:  "vendor:Test PETG",
		},
	}

	for _, c := range cases {
		t.Run(c.printer, func(t *testing.T) {
			t.Parallel()

			got, err := catalog.Compatible(c.printer)
			if err != nil {
				t.Fatal(err)
			}

			if qualities := ids(
				got.Prints,
				func(p presets.PrintPreset) string { return p.ID },
			); !slices.Equal(
				qualities,
				c.prints,
			) {
				t.Errorf("the prints are %q, and %q fit", qualities, c.prints)
			}

			if filaments := ids(
				got.Filaments,
				func(p presets.FilamentPreset) string { return p.ID },
			); !slices.Equal(
				filaments,
				c.filaments,
			) {
				t.Errorf("the filaments are %q, and %q fit", filaments, c.filaments)
			}

			for _, filament := range got.Filaments {
				if want := c.notWith[filament.ID]; !slices.Equal(filament.NotWith, want) {
					t.Errorf("%s does not fit %q, and it does not fit %q", filament.ID, filament.NotWith, want)
				}
			}

			if got.DefaultPrint != c.quality || got.DefaultFilament != c.filament {
				t.Errorf("the defaults are %q and %q, and they are %q and %q",
					got.DefaultPrint, got.DefaultFilament, c.quality, c.filament)
			}
		})
	}

	if _, err := catalog.Compatible("vendor:Test Three 0.4 nozzle"); !errors.Is(err, presets.ErrPreset) {
		t.Errorf("Compatible of a printer the catalog does not offer = %v", err)
	}
}

func TestCheckRefusesWhatDoesNotFitAndWhatAJobMayNotChange(t *testing.T) {
	t.Parallel()

	catalog := presets.NewCatalog(testBundle(t), nil)
	one := presets.Selection{
		Printer: "vendor:Test One 0.4 nozzle", Print: "vendor:0.20mm NORMAL @ONE", Filament: "vendor:Test PLA @ONE",
	}

	if err := catalog.Check(one, map[string]string{"fill_density": "25%", "temperature": "205"}); err != nil {
		t.Fatalf("Check refused a selection that fits: %v", err)
	}

	cases := []struct {
		name      string
		selection presets.Selection
		overrides map[string]string
		want      string
	}{
		{"an unknown printer", presets.Selection{Printer: "vendor:Nope"}, nil, "no printer preset"},
		{"a print of another printer", presets.Selection{Printer: one.Printer, Print: "vendor:0.30mm DRAFT @ONE 0.6",
			Filament: one.Filament}, nil, "does not fit the printer"},
		{"an unknown print", presets.Selection{Printer: one.Printer, Print: "vendor:Nope", Filament: one.Filament},
			nil, "no print preset"},
		{"a filament of another printer", presets.Selection{Printer: one.Printer, Print: one.Print,
			Filament: "vendor:Test Listed"}, nil, "does not fit the printer"},
		{"a filament the print does not take", presets.Selection{Printer: one.Printer, Print: one.Print,
			Filament: "vendor:Test PLA Fine @ONE"}, nil, "does not fit the print"},
		{"start G-code", one, map[string]string{"start_gcode": "M104 S0"}, "printer preset"},
		{"a printer setting", one, map[string]string{"nozzle_diameter": "0.6"}, "printer preset"},
		{"a script", one, map[string]string{"post_process": "/bin/sh"}, "does not let a job change"},
		{"a value out of bounds", one, map[string]string{"fill_density": "140%"}, "from 0 to 100"},
		{"an extruder the printer lacks", one, map[string]string{"infill_extruder": "2"}, "printer has 1"},
		{"a value that starts a new line", one, map[string]string{"perimeters": "\n3"}, "control character"},
	}

	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()

			err := catalog.Check(c.selection, c.overrides)
			if !errors.Is(err, presets.ErrPreset) || !strings.Contains(err.Error(), c.want) {
				t.Fatalf("Check = %v, and it refuses with %q", err, c.want)
			}
		})
	}
}

func readConfigText(text string) map[string]string {
	out := map[string]string{}

	for line := range strings.SplitSeq(text, "\n") {
		if key, value, found := strings.Cut(line, " = "); found {
			out[key] = value
		}
	}

	return out
}

func TestConfigWritesThePresetsAndTheOverrides(t *testing.T) {
	t.Parallel()

	catalog := presets.NewCatalog(testBundle(t), nil)

	text, err := catalog.Config(presets.Selection{
		Printer: "vendor:Test One 0.4 nozzle", Print: "vendor:0.20mm NORMAL @ONE", Filament: "vendor:Test PLA @ONE",
	}, map[string]string{"fill_density": "25.0%", "layer_height": "0.20"})
	if err != nil {
		t.Fatal(err)
	}

	config := readConfigText(text)

	if config["layer_height"] != "0.2" {
		t.Errorf("layer_height = %q, and an override is written as PrusaSlicer writes it", config["layer_height"])
	}

	want := map[string]string{
		"printer_settings_id":  "Test One 0.4 nozzle",
		"print_settings_id":    "0.20mm NORMAL @ONE",
		"filament_settings_id": `"Test PLA @ONE"`,
		"fill_density":         "25%",
		"perimeters":           "4",
		"temperature":          "210",
		"start_gcode":          "G28 ; home",
	}

	for key, value := range want {
		if config[key] != value {
			t.Errorf("%s = %q, and the job is sliced with %q", key, config[key], value)
		}
	}

	for _, key := range []string{"post_process", "inherits", "alias", "compatible_printers_condition"} {
		if _, found := config[key]; found {
			t.Errorf("the config holds %s", key)
		}
	}

	// A printer of two extruders takes the filament in each.
	text, err = catalog.Config(presets.Selection{
		Printer: "vendor:Test Two 0.4 nozzle", Print: "vendor:0.20mm NORMAL @TWO", Filament: "vendor:Test PETG",
	}, nil)
	if err != nil {
		t.Fatal(err)
	}

	config = readConfigText(text)
	if config["temperature"] != "240,240" || config["filament_settings_id"] != `"Test PETG";"Test PETG"` {
		t.Errorf("the two extruders take %q and %q", config["temperature"], config["filament_settings_id"])
	}
}

// A saved profile is split into its three presets. Chosen together they
// slice with the profile exactly as it was saved.
func TestASavedProfileIsThreePresetsThatMakeItWholeAgain(t *testing.T) {
	t.Parallel()

	saved := strings.Join([]string{
		"bed_shape = 0x0,180x0,180x180,0x180", "filament_type = PETG", "gcode_flavor = marlin2",
		"layer_height = 0.15", "max_print_height = 180", "nozzle_diameter = 0.4", "perimeters = 3",
		"printer_model = ONE", "printer_notes = PRINTER_MODEL_ONE", "printer_technology = FFF",
		"temperature = 240", "wipe_tower_x = 170",
	}, "\n") + "\n"

	catalog := presets.NewCatalog(testBundle(t), map[string]string{"mini-petg": saved})
	selection := presets.Selection{
		Printer:  "profile:mini-petg",
		Print:    "profile:mini-petg",
		Filament: "profile:mini-petg",
	}

	if err := catalog.Check(selection, nil); err != nil {
		t.Fatal(err)
	}

	text, err := catalog.Config(selection, nil)
	if err != nil {
		t.Fatal(err)
	}

	if got, want := readConfigText(text), readConfigText(saved); !maps.Equal(got, want) {
		t.Fatalf("the presets slice with\n%v\nand the profile is\n%v", got, want)
	}

	printer := catalog.Printers()[0]
	if printer.ID != "profile:mini-petg" || printer.Bed == nil || printer.Bed.MaxX != 180 ||
		printer.Source != presets.SourceProfile {
		t.Errorf("the saved printer is %+v", printer)
	}

	// The saved printer is of a model the bundle describes, so the vendor's
	// prints for that model fit it too.
	fits, err := catalog.Compatible("profile:mini-petg")
	if err != nil {
		t.Fatal(err)
	}

	prints := ids(fits.Prints, func(p presets.PrintPreset) string { return p.ID })
	if !slices.Contains(prints, "vendor:0.20mm NORMAL @ONE") || !slices.Contains(prints, "profile:mini-petg") {
		t.Errorf("the prints of the saved printer are %q", prints)
	}

	if fits.DefaultPrint != "profile:mini-petg" || fits.DefaultFilament != "profile:mini-petg" {
		t.Errorf("the defaults of the saved printer are %q and %q", fits.DefaultPrint, fits.DefaultFilament)
	}
}

func TestValuesAnswerThePresetsWithPrusaSlicersDefaults(t *testing.T) {
	t.Parallel()

	catalog := presets.NewCatalog(testBundle(t), nil)

	values, err := catalog.Values(presets.Selection{
		Printer: "vendor:Test One 0.4 nozzle", Print: "vendor:0.20mm NORMAL @ONE", Filament: "vendor:Test PLA @ONE",
	})
	if err != nil {
		t.Fatal(err)
	}

	cases := map[string]string{"fill_density": "40%", "perimeters": "4", "skirts": "1"}
	for key, want := range cases {
		if values.Print[key] != want {
			t.Errorf("the print's %s is %q, and it is %q", key, values.Print[key], want)
		}
	}

	if values.Filament["temperature"] != "210" {
		t.Errorf("the filament's temperature is %q", values.Filament["temperature"])
	}

	for _, key := range []string{"start_gcode", "post_process", "compatible_printers_condition", "nozzle_diameter"} {
		if _, found := values.Print[key]; found {
			t.Errorf("the values hold %s, which a job may not change", key)
		}
	}
}

func TestLocateFindsTheProfilesOfABuild(t *testing.T) {
	t.Parallel()

	for _, layout := range []struct{ binary, bundle string }{
		{"PrusaSlicer-2.9.2/prusa-slicer", "PrusaSlicer-2.9.2/resources/profiles"},
		{"PrusaSlicer-2.7.4/bin/prusa-slicer", "PrusaSlicer-2.7.4/resources/profiles"},
		{"PrusaSlicer.app/Contents/MacOS/PrusaSlicer", "PrusaSlicer.app/Contents/Resources/profiles"},
		{"usr/bin/prusa-slicer", "usr/share/PrusaSlicer/profiles"},
	} {
		dir := t.TempDir()
		binary := filepath.Join(dir, filepath.FromSlash(layout.binary))
		bundle := filepath.Join(dir, filepath.FromSlash(layout.bundle), presets.VendorFile)

		for _, file := range []string{binary, bundle} {
			if err := os.MkdirAll(filepath.Dir(file), 0o750); err != nil {
				t.Fatal(err)
			}

			if err := os.WriteFile(file, nil, 0o600); err != nil {
				t.Fatal(err)
			}
		}

		got, found := presets.Locate(binary)
		if !found || !sameFile(t, got, bundle) {
			t.Errorf("Locate(%s) = %q, %v, and the bundle is %s", layout.binary, got, found, layout.bundle)
		}
	}

	if _, found := presets.Locate(filepath.Join(t.TempDir(), "prusa-slicer")); found {
		t.Error("Locate found a bundle beside a build that has none")
	}
}

func TestTheLibraryUnpacksTheBundleOfAnAppImageOnce(t *testing.T) {
	t.Parallel()

	if runtime.GOOS == "windows" {
		t.Skip("the stand-in AppImage is a shell script")
	}

	dir := t.TempDir()
	count := filepath.Join(dir, "runs")
	source, err := filepath.Abs(filepath.Join("testdata", "bundle.ini"))
	if err != nil {
		t.Fatal(err)
	}

	// A stand-in AppImage: given --appimage-extract and a pattern, it unpacks
	// the bundle where a real one keeps it, and counts its runs.
	appImage := filepath.Join(dir, "prusa-slicer")
	script := "#!/bin/sh\n[ \"$1\" = --appimage-extract ] || exit 2\necho run >> '" + count + "'\n" +
		"mkdir -p squashfs-root/usr/resources/profiles\ncp '" + source + "' squashfs-root/usr/resources/profiles/" +
		presets.VendorFile + "\n"

	if err = os.WriteFile(appImage, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}

	library := &presets.Library{Dir: filepath.Join(dir, "bundles")}

	for range 2 {
		bundle, bundleErr := library.Bundle(t.Context(), appImage, []string{"--appimage-extract-and-run"})
		if bundleErr != nil {
			t.Fatal(bundleErr)
		}

		if bundle.Vendor != "Test Vendor" {
			t.Fatalf("the bundle is of %q", bundle.Vendor)
		}
	}

	runs, err := os.ReadFile(count)
	if err != nil {
		t.Fatal(err)
	}

	if strings.Count(string(runs), "run") != 1 {
		t.Errorf("the AppImage ran %d times, and once unpacks the bundle", strings.Count(string(runs), "run"))
	}

	if _, err = library.Bundle(t.Context(), filepath.Join(dir, "nothing"), nil); !errors.Is(err, presets.ErrNoBundle) {
		t.Errorf("Bundle of a build with no bundle = %v", err)
	}
}

func sameFile(t *testing.T, a, b string) bool {
	t.Helper()

	first, err := os.Stat(a)
	if err != nil {
		return false
	}

	second, err := os.Stat(b)
	if err != nil {
		t.Fatal(err)
	}

	return os.SameFile(first, second)
}

// appImage writes a stand-in AppImage that unpacks a bundle of the vendor
// version given, after a pause, and counts its runs.
func appImage(t *testing.T, dir, version string, pause string) (string, string) {
	t.Helper()

	count := filepath.Join(dir, "runs")
	bundle := filepath.Join(dir, "bundle-"+version+".ini")

	if err := os.WriteFile(
		bundle,
		[]byte("[vendor]\nname = Test Vendor\nconfig_version = "+version+"\n"),
		0o600,
	); err != nil {
		t.Fatal(err)
	}

	binary := filepath.Join(dir, "prusa-slicer")
	script := "#!/bin/sh\n[ \"$1\" = --appimage-extract ] || exit 2\necho run >> '" + count + "'\nsleep " + pause + "\n" +
		"mkdir -p squashfs-root/usr/resources/profiles\ncp '" + bundle + "' squashfs-root/usr/resources/profiles/" +
		presets.VendorFile + "\n"

	if err := os.WriteFile(binary, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}

	return binary, count
}

func TestAnAppImageReplacedAtItsPathIsUnpackedAgain(t *testing.T) {
	t.Parallel()

	if runtime.GOOS == "windows" {
		t.Skip("the stand-in AppImage is a shell script")
	}

	dir := t.TempDir()
	library := &presets.Library{Dir: filepath.Join(dir, "bundles")}
	binary, _ := appImage(t, dir, "1.0.0", "0")

	first, err := library.Bundle(t.Context(), binary, []string{"--appimage-extract-and-run"})
	if err != nil {
		t.Fatal(err)
	}

	// A newer release installed over the old one, at the same path.
	_, _ = appImage(t, dir, "2.0.0", "0.01")
	later := time.Now().Add(time.Minute)

	if err = os.Chtimes(binary, later, later); err != nil {
		t.Fatal(err)
	}

	second, err := library.Bundle(t.Context(), binary, []string{"--appimage-extract-and-run"})
	if err != nil {
		t.Fatal(err)
	}

	if first.Version != "1.0.0" || second.Version != "2.0.0" {
		t.Fatalf("the bundles are %s and %s, and the AppImage was replaced by 2.0.0", first.Version, second.Version)
	}
}

func TestRequestsAtOnceUnpackAnAppImageOnce(t *testing.T) {
	t.Parallel()

	if runtime.GOOS == "windows" {
		t.Skip("the stand-in AppImage is a shell script")
	}

	dir := t.TempDir()
	library := &presets.Library{Dir: filepath.Join(dir, "bundles")}
	binary, count := appImage(t, dir, "1.0.0", "0.3")

	const requests = 8

	errs := make(chan error, requests)

	var wait sync.WaitGroup

	for range requests {
		wait.Go(func() {
			bundle, err := library.Bundle(t.Context(), binary, []string{"--appimage-extract-and-run"})
			if err == nil && bundle.Version != "1.0.0" {
				err = errors.New("the bundle is of another version")
			}

			errs <- err
		})
	}

	wait.Wait()
	close(errs)

	for err := range errs {
		if err != nil {
			t.Fatal(err)
		}
	}

	runs, err := os.ReadFile(count)
	if err != nil {
		t.Fatal(err)
	}

	if n := strings.Count(string(runs), "run"); n != 1 {
		t.Errorf("the AppImage ran %d times for %d requests at once, and once unpacks it", n, requests)
	}
}

// An AppImage replaced by one of the same size, with its modification time
// set back, kept the bundle of the one it replaced.
func TestAnAppImageReplacedWithTheSameSizeAndTimeIsUnpackedAgain(t *testing.T) {
	t.Parallel()

	if runtime.GOOS == "windows" {
		t.Skip("the stand-in AppImage is a shell script")
	}

	dir := t.TempDir()
	library := &presets.Library{Dir: filepath.Join(dir, "bundles")}
	binary, _ := appImage(t, dir, "1.0.0", "0")

	before, err := os.Stat(binary)
	if err != nil {
		t.Fatal(err)
	}

	first, err := library.Bundle(t.Context(), binary, []string{"--appimage-extract-and-run"})
	if err != nil {
		t.Fatal(err)
	}

	// The new release is written beside the old one and renamed over it,
	// as an installer does, with the old time set on it.
	// A folder whose path is as long, so the stand-in is as large.
	next, _ := appImage(t, t.TempDir(), "2.0.0", "0")
	if err = os.Chtimes(next, before.ModTime(), before.ModTime()); err != nil {
		t.Fatal(err)
	}

	if err = os.Rename(next, binary); err != nil {
		t.Fatal(err)
	}

	after, err := os.Stat(binary)
	if err != nil {
		t.Fatal(err)
	}

	if after.Size() != before.Size() || !after.ModTime().Equal(before.ModTime()) {
		t.Fatalf("the stand-in changed its size or time: %d %v, %d %v",
			before.Size(), before.ModTime(), after.Size(), after.ModTime())
	}

	second, err := library.Bundle(t.Context(), binary, []string{"--appimage-extract-and-run"})
	if err != nil {
		t.Fatal(err)
	}

	if first.Version != "1.0.0" || second.Version != "2.0.0" {
		t.Fatalf("the bundles are %s and %s, and the AppImage was replaced by 2.0.0", first.Version, second.Version)
	}
}

// The page matches a printer of several tools to a preset by the nozzle of
// each one, and the preset told the first alone.
func TestAPrinterPresetNamesTheNozzleOfEachExtruder(t *testing.T) {
	t.Parallel()

	bundle, err := presets.Parse(strings.NewReader(`[printer_model:TWO]
variants = 0.4

[printer:Two]
printer_technology = FFF
printer_model = TWO
printer_variant = 0.4
nozzle_diameter = 0.4,0.6,0.4
nozzle_high_flow = 0,1
`), "Test")
	if err != nil {
		t.Fatal(err)
	}

	printers := presets.NewCatalog(bundle, nil).Printers()
	if len(printers) != 1 {
		t.Fatalf("the catalog offers %d printers", len(printers))
	}

	got := printers[0]
	if !slices.Equal(got.NozzlesMM, []float64{0.4, 0.6, 0.4}) ||
		!slices.Equal(got.HighFlows, []bool{false, true, false}) || got.Extruders != 3 {
		t.Errorf("the printer has nozzles %v and flows %v", got.NozzlesMM, got.HighFlows)
	}
}

// The page draws the pictures a printer preset asks for, inherited like any
// other setting, and a preset with none asks for none.
func TestAPrinterPresetNamesThePicturesItsPrinterShows(t *testing.T) {
	t.Parallel()

	bundle, err := presets.Parse(strings.NewReader(`[printer_model:ONE]
variants = 0.4

[printer:*common*]
printer_technology = FFF
nozzle_diameter = 0.4
thumbnails = 16x16/QOI, 313x173/QOI, 440x240/QOI, 480x240/QOI, 300x300/PNG

[printer:One]
inherits = *common*
printer_model = ONE
printer_variant = 0.4

[printer:Old]
printer_technology = FFF
printer_model = ONE
printer_variant = 0.4
nozzle_diameter = 0.4
thumbnails = 16x16,220x124
thumbnails_format = PNG
`), "Test")
	if err != nil {
		t.Fatal(err)
	}

	got := map[string][]thumbnails.Size{}
	for _, printer := range presets.NewCatalog(bundle, nil).Printers() {
		got[printer.Name] = printer.Thumbnails
	}

	want := map[string][]thumbnails.Size{
		"One": {
			{Width: 16, Height: 16, Format: thumbnails.QOI}, {Width: 313, Height: 173, Format: thumbnails.QOI},
			{Width: 440, Height: 240, Format: thumbnails.QOI}, {Width: 480, Height: 240, Format: thumbnails.QOI},
			{Width: 300, Height: 300, Format: thumbnails.PNG},
		},
		"Old": {{Width: 16, Height: 16, Format: thumbnails.PNG}, {Width: 220, Height: 124, Format: thumbnails.PNG}},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("the printers ask for %v", got)
	}
}
