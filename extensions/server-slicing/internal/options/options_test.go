package options_test

import (
	"errors"
	"strings"
	"testing"

	"github.com/prusa3d/server-slicing/internal/options"
)

// The table is read from PrusaSlicer's source, so these cases pin what that
// source said at the release the table names. A regenerated table that loses
// a class or misreads a kind fails here.
func TestTheTableHoldsPrusaSlicersObjectAndRegionSettings(t *testing.T) {
	t.Parallel()

	if options.SourceVersion != "2.9.2" {
		t.Errorf("the table is read from PrusaSlicer %s, and the server runs 2.9.2", options.SourceVersion)
	}

	// PrintObjectConfig and PrintRegionConfig of 2.9.2 list 139 options
	// between them, and extruder is read besides.
	const lowest = 130
	if options.Keys() < lowest {
		t.Fatalf("the table holds %d settings, and PrusaSlicer 2.9.2 has more than %d", options.Keys(), lowest)
	}

	cases := []struct {
		key   string
		kind  options.Kind
		scope options.Scope
	}{
		{"layer_height", options.KindFloat, options.ScopeObject},
		{"support_material", options.KindBool, options.ScopeObject},
		{"brim_width", options.KindFloat, options.ScopeObject},
		{"fill_density", options.KindPercent, options.ScopeRegion},
		{"fill_pattern", options.KindEnum, options.ScopeRegion},
		{"perimeters", options.KindInt, options.ScopeRegion},
		{"top_solid_layers", options.KindInt, options.ScopeRegion},
		{"extruder", options.KindInt, options.ScopeRegion},
	}

	for _, c := range cases {
		got, found := options.Lookup(c.key)
		if !found || got.Kind != c.kind || got.Scope != c.scope {
			t.Errorf("%s is %+v, %v, and PrusaSlicer defines kind %d in scope %d", c.key, got, found, c.kind, c.scope)
		}
	}

	// A printer, a filament or a print-wide setting is no object's to change.
	for _, key := range []string{"post_process", "bed_shape", "output_filename_format", "gcode_label_objects",
		"temperature", "start_gcode", "nozzle_diameter"} {
		if _, found := options.Lookup(key); found {
			t.Errorf("%s is in the table, and it is not a setting of an object or a region", key)
		}
	}
}

func TestCheckHoldsAValueToItsDefinition(t *testing.T) {
	t.Parallel()

	cases := []struct {
		name  string
		where options.Where
		key   string
		value string
		want  string
	}{
		{"infill as a percent", options.OnObject, "fill_density", "40%", ""},
		{"infill as a number", options.OnObject, "fill_density", "40", ""},
		{"infill above 100", options.OnObject, "fill_density", "140%", "from 0 to 100"},
		{"a known pattern", options.OnPart, "fill_pattern", "gyroid", ""},
		{"an unknown pattern", options.OnPart, "fill_pattern", "spiral", "takes one of"},
		{"perimeters", options.OnObject, "perimeters", "3", ""},
		{"perimeters as a fraction", options.OnObject, "perimeters", "2.5", "whole number"},
		{"negative perimeters", options.OnObject, "perimeters", "-1", "from 0"},
		{"supports on", options.OnObject, "support_material", "1", ""},
		{"supports as a word", options.OnObject, "support_material", "true", "1 or 0"},
		{"layer height", options.OnObject, "layer_height", "0.15", ""},
		{"layer height as a word", options.OnObject, "layer_height", "fine", "takes a number"},
		{"layer height in exponent form", options.OnObject, "layer_height", "1e-1", "takes a number"},
		{"an object setting on a part", options.OnPart, "layer_height", "0.15", "whole object"},
		{"a region setting on a part", options.OnPart, "fill_density", "15%", ""},
		{"a misspelt setting", options.OnObject, "fill_densty", "15%", "has no setting"},
		{"a printer setting", options.OnObject, "bed_shape", "0x0,1x0,1x1", "has no setting"},
		{"a script", options.OnObject, "post_process", "/bin/sh", "has no setting"},
		{"an empty value", options.OnObject, "top_solid_layers", "", "whole number"},
		{
			"a whole number past 32 bits",
			options.OnObject,
			"top_solid_layers",
			"2147483648",
			"from -2147483648 to 2147483647",
		},
		{"a whole number below 32 bits", options.OnObject, "bottom_solid_layers", "-2147483649", "from -2147483648"},
		{"the largest 32-bit number", options.OnObject, "top_solid_layers", "2147483647", ""},
		{"a whole number over its own bound", options.OnObject, "perimeters", "10001", "from 0 to 10000"},
		{"a long value", options.OnObject, "fill_pattern", strings.Repeat("a", 65), "longer than"},
	}

	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()

			err := options.Check(c.where, c.key, c.value)

			switch {
			case c.want == "" && err != nil:
				t.Fatalf("Check(%s=%s) refused it: %v", c.key, c.value, err)
			case c.want != "" && (err == nil || !strings.Contains(err.Error(), c.want)):
				t.Fatalf("Check(%s=%s) = %v, and it refuses with %q", c.key, c.value, err, c.want)
			case c.want != "" && !errors.Is(err, options.ErrSetting):
				t.Fatalf("Check(%s=%s) = %v, which is not ErrSetting", c.key, c.value, err)
			}
		})
	}
}
