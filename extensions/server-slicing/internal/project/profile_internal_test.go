package project

import (
	"strings"
	"testing"
)

// The names are those PrusaSlicer 2.9's LabelObjects.cpp gives in the
// firmware style.
func TestLabelNameIsPrusaSlicersName(t *testing.T) {
	t.Parallel()

	long := strings.Repeat("a", 59) + "žluťoučký"

	cases := []struct {
		name     string
		instance int
		more     bool
		klipper  bool
		want     string
	}{
		{"Bracket", 1, false, false, "Bracket"},
		{"Bracket", 2, true, false, "Bracket (Instance 2)"},
		{long, 1, false, false, strings.Repeat("a", 59) + "..."},
		{"part-1.stl", 1, true, true, "part_1_stl_(Instance_1)"},
	}

	for _, c := range cases {
		if got := labelName(c.name, c.instance, c.more, c.klipper); got != c.want {
			t.Errorf("labelName(%q, %d, %v, %v) = %q, and PrusaSlicer writes %q",
				c.name, c.instance, c.more, c.klipper, got, c.want)
		}
	}
}
