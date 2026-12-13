package presets

import (
	"errors"
	"testing"
)

// The arithmetic and the comparisons of PrusaSlicer's PlaceholderParser.
func TestConditionsEvaluateAsPlaceholderParser(t *testing.T) {
	t.Parallel()

	vars := func(name string) (string, bool) {
		value, found := map[string]string{
			"nozzle_diameter":  "0.4,0.6",
			"printer_notes":    `Keep these.\nPRINTER_MODEL_MK4S`,
			"printer_model":    "MK4S",
			"num_extruders":    "2",
			"nozzle_high_flow": "1,0",
			"layer_height":     "0.2",
		}[name]

		return value, found
	}

	cases := []struct {
		condition string
		want      bool
	}{
		{"nozzle_diameter[0] * 2 == 0.8", true},
		{"nozzle_diameter[0] * 2 == 2", false},
		{"nozzle_diameter[1] - nozzle_diameter[0] > 0.1", true},
		{"num_extruders * 2 + 1 == 5", true},
		{"num_extruders / 4 == 0", true},
		{"num_extruders % 2 == 0", true},
		{"layer_height / 2 == 0.1", true},
		{"-num_extruders + 3 == 1", true},
		{`printer_model + "X" == "MK4SX"`, true},
		{"printer_notes=~/.*MK4S.*/ and nozzle_high_flow[0]", true},
		{"printer_notes!~/.*MK4S.*/ or ! nozzle_high_flow[1]", true},
		{"(num_extruders > 1) and not (layer_height >= 0.3)", true},
	}

	for _, c := range cases {
		got, err := evaluate(c.condition, vars)
		if err != nil || got != c.want {
			t.Errorf("%s = %v, %v, and PlaceholderParser answers %v", c.condition, got, err, c.want)
		}
	}

	for _, broken := range []string{
		"no_such_setting == 3", "nozzle_diameter == 0.4", "num_extruders / 0 == 1", "printer_model * 2 == 2",
		"nozzle_diameter[0] ==", "(num_extruders > 1", "nozzle_diameter[5] == 0.4",
	} {
		if _, err := evaluate(broken, vars); !errors.Is(err, errCondition) {
			t.Errorf("%s = %v, and it cannot be evaluated", broken, err)
		}
	}
}
