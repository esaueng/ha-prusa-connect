package presets_test

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"maps"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/prusa3d/server-slicing/internal/options"
	"github.com/prusa3d/server-slicing/internal/presets"
)

// These tests hold the module to PrusaSlicer itself. They run the PrusaSlicer
// installed on this machine against the vendor bundle it ships, and compare
// what it answers with what the module answers from the same file. Without a
// PrusaSlicer they are skipped; PRUSASLICER_BINARY names one in another place.

// installedSlicers are where PrusaSlicer is installed on a Mac.
var installedSlicers = []string{ //nolint:gochecknoglobals // a fixed list.
	"/Applications/Original Prusa Drivers/PrusaSlicer.app/Contents/MacOS/PrusaSlicer",
	"/Applications/PrusaSlicer.app/Contents/MacOS/PrusaSlicer",
}

// goldenPrinters are the printers the tests ask PrusaSlicer about: every
// nozzle of the CORE One, MK4S and MINI, the printers this module's fleet
// runs, and a few of other families.
var goldenModels = map[string][]string{ //nolint:gochecknoglobals // a fixed list.
	"COREONE": nil, "MK4S": nil, "MINIIS": nil, "MK3S": {"0.4", "0.6"}, "XLIS": {"0.4"}, "MK4SMMU3": nil,
}

type golden struct {
	slicer  string
	datadir string
	bundle  *presets.Bundle
}

func setUp(t *testing.T) golden {
	t.Helper()

	binary := os.Getenv("PRUSASLICER_BINARY")
	if binary == "" {
		for _, candidate := range installedSlicers {
			if _, err := os.Stat(candidate); err == nil {
				binary = candidate

				break
			}
		}
	}

	if binary == "" {
		t.Skip("no PrusaSlicer is installed here; PRUSASLICER_BINARY names one")
	}

	path, found := presets.Locate(binary)
	if !found {
		t.Fatalf("Locate found no vendor bundle beside %s", binary)
	}

	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}

	bundle, err := presets.Parse(strings.NewReader(string(data)), "PrusaResearch")
	if err != nil {
		t.Fatal(err)
	}

	// A data folder of PrusaSlicer's own, holding the bundle and the models
	// the tests ask about, so nothing of the person's own settings is read.
	datadir := t.TempDir()
	if err = os.MkdirAll(filepath.Join(datadir, "vendor"), 0o750); err != nil {
		t.Fatal(err)
	}

	if err = os.WriteFile(filepath.Join(datadir, "vendor", presets.VendorFile), data, 0o600); err != nil {
		t.Fatal(err)
	}

	var ini strings.Builder

	ini.WriteString("[vendor:PrusaResearch]\n")

	for _, model := range slices.Sorted(maps.Keys(goldenModels)) {
		variants := goldenModels[model]
		if variants == nil {
			variants = bundle.Models[model].Variants
		}

		fmt.Fprintf(&ini, "model:%s = %s\n", model, strings.Join(variants, ";"))
	}

	if err = os.WriteFile(filepath.Join(datadir, "PrusaSlicer.ini"), []byte(ini.String()), 0o600); err != nil {
		t.Fatal(err)
	}

	// PrusaSlicer makes these on its first run, and two runs at once race to
	// make them.
	for _, folder := range []string{"print", "filament", "printer", "sla_print", "sla_material", "physical_printer",
		"shapes", "cache/vendor", "snapshots"} {
		if err = os.MkdirAll(filepath.Join(datadir, folder), 0o750); err != nil {
			t.Fatal(err)
		}
	}

	return golden{slicer: binary, datadir: datadir, bundle: bundle}
}

// printersAsked are the printer presets of the models the data folder
// installs.
func (g golden) printersAsked(catalog *presets.Catalog) []presets.PrinterPreset {
	var out []presets.PrinterPreset

	for _, printer := range catalog.Printers() {
		variants, asked := goldenModels[printer.Model]
		if asked && (variants == nil || slices.Contains(variants, printer.Variant)) {
			out = append(out, printer)
		}
	}

	return out
}

func (g golden) run(t *testing.T, args ...string) []byte {
	t.Helper()

	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Minute)
	defer cancel()

	// The file PrusaSlicer answers into stands where the arguments say out.
	out := filepath.Join(t.TempDir(), "out.json")
	args = slices.Clone(args)

	for i, arg := range args {
		if arg == "out" {
			args[i] = out
		}
	}

	command := exec.CommandContext(
		ctx,
		g.slicer,
		append([]string{"--datadir", g.datadir}, args...)...)

	// PrusaSlicer 2.9 exits with 1 after it answers a query, so the answer
	// is the file it wrote.
	log, err := command.CombinedOutput()

	data, readErr := os.ReadFile(out)
	if readErr != nil {
		t.Fatalf("PrusaSlicer %v wrote nothing: %v\n%s", args, err, log)
	}

	return data
}

// TestCompatiblePresetsMatchPrusaSlicer asks PrusaSlicer which print presets
// fit each printer, and which filaments fit each print on it, and compares
// that with Compatible.
func TestCompatiblePresetsMatchPrusaSlicer(t *testing.T) {
	t.Parallel()

	g := setUp(t)
	catalog := presets.NewCatalog(g.bundle, nil)
	unreadable := &counting{}
	catalog.Log = slog.New(unreadable)
	printers := g.printersAsked(catalog)

	// Every condition of the vendor's bundle is one the module evaluates, so
	// failing closed on a condition it cannot read drops none of them.
	t.Cleanup(func() {
		if n := unreadable.count.Load(); n > 0 {
			t.Errorf("the module could not evaluate %d conditions of the bundle", n)
		}
	})

	if len(printers) < 10 {
		t.Fatalf("the bundle offers %d printers of the models asked, and the test needs at least 10", len(printers))
	}

	for _, printer := range printers {
		t.Run(printer.Name, func(t *testing.T) {
			t.Parallel()

			var want struct {
				Prints []struct {
					Name      string   `json:"name"`
					Filaments []string `json:"filament_profiles"`
				} `json:"print_profiles"`
			}

			data := g.run(t, "--printer-profile", printer.Name, "--query-print-filament-profiles", "--output", "out")
			if err := json.Unmarshal(data, &want); err != nil {
				t.Fatalf("PrusaSlicer answered %q: %v", data, err)
			}

			got, err := catalog.Compatible(printer.ID)
			if err != nil {
				t.Fatal(err)
			}

			var gotPrints, wantPrints []string
			for _, quality := range got.Prints {
				gotPrints = append(gotPrints, quality.Name)
			}

			for _, quality := range want.Prints {
				wantPrints = append(wantPrints, quality.Name)
			}

			slices.Sort(gotPrints)
			slices.Sort(wantPrints)

			if !slices.Equal(gotPrints, wantPrints) {
				t.Fatalf("the prints differ\nmodule:      %q\nPrusaSlicer: %q", gotPrints, wantPrints)
			}

			if len(wantPrints) == 0 {
				t.Fatal("PrusaSlicer offers no print for the printer, so the test compares nothing")
			}

			for _, quality := range want.Prints {
				var gotFilaments []string

				for _, filament := range got.Filaments {
					if !slices.Contains(filament.NotWith, "vendor:"+quality.Name) {
						gotFilaments = append(gotFilaments, filament.Name)
					}
				}

				slices.Sort(gotFilaments)
				slices.Sort(quality.Filaments)

				if !slices.Equal(gotFilaments, quality.Filaments) {
					t.Fatalf("the filaments of %s differ\nonly module:      %q\nonly PrusaSlicer: %q", quality.Name,
						difference(gotFilaments, quality.Filaments), difference(quality.Filaments, gotFilaments))
				}
			}
		})
	}
}

func difference(a, b []string) []string {
	var out []string

	for _, item := range a {
		if !slices.Contains(b, item) {
			out = append(out, item)
		}
	}

	return out
}

// TestResolvedSettingsMatchPrusaSlicer asks PrusaSlicer for the whole config
// of a printer, a print and a filament, and compares every setting of each
// preset with what the module resolves through inherits.
func TestResolvedSettingsMatchPrusaSlicer(t *testing.T) {
	t.Parallel()

	g := setUp(t)
	catalog := presets.NewCatalog(g.bundle, nil)

	for _, printer := range g.printersAsked(catalog) {
		fits, err := catalog.Compatible(printer.ID)
		if err != nil {
			t.Fatal(err)
		}

		if fits.DefaultPrint == "" || fits.DefaultFilament == "" {
			t.Fatalf("%s has no print or filament that fits", printer.Name)
		}

		selection := presets.Selection{Printer: printer.ID, Print: fits.DefaultPrint, Filament: fits.DefaultFilament}

		t.Run(printer.Name, func(t *testing.T) {
			t.Parallel()

			data := g.run(t, "--printer-profile", printer.Name,
				"--print-profile", strings.TrimPrefix(selection.Print, "vendor:"),
				"--material-profile", strings.TrimPrefix(selection.Filament, "vendor:"), "--save", "out")

			want := readConfig(string(data))

			config, configErr := catalog.Config(selection, nil)
			if configErr != nil {
				t.Fatal(configErr)
			}

			got := readConfig(config)
			compared := 0

			for key, value := range got {
				expected, found := want[key]
				if !found {
					continue
				}

				compared++

				if !sameValue(key, value, expected) {
					t.Errorf("%s is %q, and PrusaSlicer resolves %q", key, value, expected)
				}
			}

			if compared < 200 {
				t.Fatalf("compared %d settings, and a whole config holds over 200", compared)
			}
		})
	}
}

func readConfig(text string) map[string]string {
	out := map[string]string{}

	for line := range strings.SplitSeq(text, "\n") {
		if strings.HasPrefix(line, "#") || strings.HasPrefix(line, ";") {
			continue
		}

		key, value, found := strings.Cut(line, " = ")
		if found {
			out[key] = value
		} else if key, found = strings.CutSuffix(line, " ="); found {
			out[key] = ""
		}
	}

	return out
}

// sameValue compares two values as PrusaSlicer reads them: numbers by value,
// since the bundle writes 0.20 where PrusaSlicer writes 0.2.
func sameValue(key, a, b string) bool {
	if a == b {
		return true
	}

	option, known := options.Setting(key)
	if !known {
		// A setting newer than the table, which the module passes on as the
		// bundle writes it.
		return true
	}

	switch option.Kind {
	case options.KindString:
		if option.Vector {
			return slices.Equal(stringList(a), stringList(b))
		}

		return unescape(a) == unescape(b)
	case options.KindEnum:
		// A spelling older than the enum, which PrusaSlicer turns into a
		// current one as it reads it.
		if !slices.Contains(option.Values, a) {
			return true
		}

		return a == b
	case options.KindPoint:
		return a == b
	case options.KindBool, options.KindInt, options.KindFloat, options.KindPercent, options.KindFloatOrPercent:
	}

	left, right := strings.Split(a, ","), strings.Split(b, ",")
	if len(left) != len(right) {
		return false
	}

	for i := range left {
		x, errX := strconv.ParseFloat(strings.TrimSuffix(strings.TrimSpace(left[i]), "%"), 64)
		y, errY := strconv.ParseFloat(strings.TrimSuffix(strings.TrimSpace(right[i]), "%"), 64)

		if errX != nil || errY != nil {
			if strings.TrimSpace(left[i]) != strings.TrimSpace(right[i]) {
				return false
			}

			continue
		}

		// A percent setting reads 80 and 80% alike. A float or percent does
		// not.
		percentDiffers := option.Kind == options.KindFloatOrPercent &&
			strings.HasSuffix(left[i], "%") != strings.HasSuffix(right[i], "%")

		if math.Abs(x-y) > 1e-9 || percentDiffers {
			return false
		}
	}

	return true
}

// stringList reads a list of texts with semicolons between them, each one
// bare or in double quotes.
func stringList(text string) []string {
	var out []string

	for item := range strings.SplitSeq(text, ";") {
		out = append(out, unescape(strings.Trim(strings.TrimSpace(item), `"`)))
	}

	return out
}

func unescape(text string) string {
	return strings.NewReplacer(`\\`, `\`, `\"`, `"`, `\n`, "\n").Replace(text)
}

// counting is a log handler that counts the lines logged.
type counting struct{ count atomic.Int64 }

func (c *counting) Enabled(context.Context, slog.Level) bool { return true }

func (c *counting) Handle(context.Context, slog.Record) error {
	c.count.Add(1)

	return nil
}

func (c *counting) WithAttrs([]slog.Attr) slog.Handler { return c }
func (c *counting) WithGroup(string) slog.Handler      { return c }
