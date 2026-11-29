package options_test

import (
	"errors"
	"strings"
	"testing"

	"github.com/prusa3d/server-slicing/internal/options"
)

// commandKeys are the settings that run a command, carry G-code, or name a
// file the slicer writes. None of them may ever come from a job.
var commandKeys = []string{ //nolint:gochecknoglobals // a fixed list.
	"start_gcode", "end_gcode", "before_layer_gcode", "layer_gcode", "toolchange_gcode", "between_objects_gcode",
	"color_change_gcode", "pause_print_gcode", "template_custom_gcode", "start_filament_gcode",
	"end_filament_gcode", "post_process", "output_filename_format", "gcode_substitutions", "notes",
	"filament_notes", "printer_notes", "print_host", "printhost_apikey", "printhost_cafile", "thumbnails",
	"binary_gcode", "gcode_flavor", "gcode_label_objects", "inherits", "compatible_printers",
	"compatible_printers_condition", "compatible_prints", "compatible_prints_condition", "bed_custom_texture",
	"bed_custom_model", "filament_ramming_parameters",
}

func TestNoSettingThatRunsACommandOrWritesAFileIsSafe(t *testing.T) {
	t.Parallel()

	for _, key := range commandKeys {
		option, found := options.Setting(key)
		if !found {
			t.Errorf("%s is not in the table, so this test checks nothing of it", key)

			continue
		}

		if option.Safe {
			t.Errorf("%s may be set by a job, and it runs a command, carries G-code or names a file", key)
		}

		if err := options.CheckOverride(key, "x"); err == nil || !errors.Is(err, options.ErrSetting) {
			t.Errorf("CheckOverride(%s) = %v, and it refuses the setting", key, err)
		}
	}
}

// The rule the generator applies, checked on every setting of the table: a
// setting a job may change is a number, a switch or a choice of a print or a
// filament preset, and its name says nothing of G-code, scripts or files.
func TestEverySafeSettingIsANumberASwitchOrAChoiceOfAPrintOrFilament(t *testing.T) {
	t.Parallel()

	safe := 0

	for _, section := range []options.Section{options.SectionPrint, options.SectionFilament, options.SectionPrinter} {
		for _, key := range options.SafeKeys(section) {
			safe++

			option, _ := options.Setting(key)

			switch {
			case option.Section == options.SectionPrinter:
				t.Errorf("%s is a printer setting, which only an operator changes", key)
			case option.Kind == options.KindString || option.Kind == options.KindPoint:
				t.Errorf("%s is text, and a job may set it", key)
			case option.Kind == options.KindEnum && option.Vector:
				t.Errorf("%s is a list of choices, and a job may set it", key)
			}

			for _, word := range []string{"gcode", "script", "post_process", "output_filename", "notes", "host"} {
				if strings.Contains(key, word) {
					t.Errorf("%s names %s, and a job may set it", key, word)
				}
			}
		}
	}

	// PrusaSlicer 2.9.2 has some 250 such settings. A table that lost most of
	// them would pass every check above.
	if safe < 200 {
		t.Fatalf("the table lets a job change %d settings, and PrusaSlicer 2.9.2 has over 200", safe)
	}

	for _, key := range []string{"layer_height", "fill_density", "perimeters", "support_material", "brim_width",
		"temperature", "first_layer_temperature", "bed_temperature", "fan_always_on", "filament_retract_length",
		"perimeter_speed", "skirts"} {
		if option, _ := options.Setting(key); !option.Safe {
			t.Errorf("%s is not safe, and a person changes it in PrusaSlicer's Simple or Advanced mode", key)
		}
	}
}

func TestCheckOverrideHoldsAJobsSettingToItsDefinition(t *testing.T) {
	t.Parallel()

	cases := []struct {
		name, key, value, want string
	}{
		{"infill", "fill_density", "25%", ""},
		{"a nozzle temperature", "temperature", "215", ""},
		{"a temperature for two extruders", "temperature", "215,220", ""},
		{"a temperature as a word", "temperature", "hot", "whole number"},
		{"a temperature over PrusaSlicer's bound", "temperature", "1501", "from 0 to 1500"},
		{"a filament override left to the printer", "filament_retract_length", "nil", ""},
		{"a filament override", "filament_retract_length", "0.8", ""},
		{"nil on a setting that is not nullable", "temperature", "nil", "whole number"},
		{"a choice", "fill_pattern", "gyroid", ""},
		{"a choice PrusaSlicer reads but does not offer", "fill_pattern", "monotonic", ""},
		{"a choice it does not read", "fill_pattern", "spiral", "takes one of"},
		{"a printer setting", "nozzle_diameter", "0.6", "printer preset"},
		{"a printer's retraction", "retract_length", "1", "printer preset"},
		{"start G-code", "start_gcode", "M104 S0", "printer preset"},
		{"filament start G-code", "start_filament_gcode", "M104 S0", "does not let a job change"},
		{"a script", "post_process", "/bin/sh -c id", "does not let a job change"},
		{"a file name", "output_filename_format", "../x", "does not let a job change"},
		{"a name PrusaSlicer has not", "layer_heigth", "0.2", "has no preset setting"},
		{"a long value", "temperature", strings.Repeat("1,", 100), "longer than"},
		{"a new line before a number", "perimeters", "\n3", "control character"},
		{"a new line after a number", "perimeters", "3\nstart_gcode = M104", "control character"},
		{"a carriage return", "perimeters", "3\r", "control character"},
		{"a space inside a number", "temperature", "21 5", "space"},
		{"a space around a number", "perimeters", " 3", "space"},
		{"a tab in a list", "temperature", "215,\t220", "control character"},
		{"an equals sign", "fill_pattern", "gyroid=1", "="},
	}

	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()

			err := options.CheckOverride(c.key, c.value)

			switch {
			case c.want == "" && err != nil:
				t.Fatalf("CheckOverride(%s=%s) refused it: %v", c.key, c.value, err)
			case c.want != "" && (err == nil || !strings.Contains(err.Error(), c.want)):
				t.Fatalf("CheckOverride(%s=%s) = %v, and it refuses with %q", c.key, c.value, err, c.want)
			}
		})
	}
}

func TestAnOverrideIsWrittenAsPrusaSlicerWritesIt(t *testing.T) {
	t.Parallel()

	cases := []struct{ key, value, want string }{
		{"layer_height", "0.20", "0.2"},
		{"layer_height", ".2", "0.2"},
		{"perimeters", "03", "3"},
		{"fill_density", "40", "40%"},
		{"fill_density", "40.0%", "40%"},
		{"first_layer_height", "75%", "75%"},
		{"first_layer_height", "0.30", "0.3"},
		{"temperature", "215,0220", "215,220"},
		{"cooling", "1, 0", "1,0"},
		{"temperature", " 215 , 220 ", "215,220"},
		{"filament_retract_length", "nil", "nil"},
		{"fill_pattern", "gyroid", "gyroid"},
	}

	for _, c := range cases {
		got, err := options.CanonicalOverride(c.key, c.value)
		if err != nil || got != c.want {
			t.Errorf("CanonicalOverride(%s=%q) = %q, %v, and PrusaSlicer writes %q", c.key, c.value, got, err, c.want)
		}
	}
}
