// Package options knows the settings of PrusaSlicer's FFF print, filament
// and printer presets, which of them an object and a part of an object may
// change, and which of them a person may change in a job. It checks a value
// against PrusaSlicer's own definition of the setting.
//
// The table is generated from PrusaSlicer's config definitions at one release
// tag (generate.go), never written by hand. PrusaSlicer stops reading a
// project when an object names a setting it does not know, so a job is
// refused here first, with a message that names the object and the setting.
package options

//go:generate go run generate.go -version 2.9.2
//go:generate pnpm --dir ../../ui exec prettier --write src/settings/catalog.ts

import (
	"errors"
	"fmt"
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// Kind is how PrusaSlicer writes a value of a setting.
type Kind int

// The kinds an object's settings take.
const (
	// KindBool is 1 or 0.
	KindBool Kind = iota + 1
	// KindInt is a whole number.
	KindInt
	// KindFloat is a number.
	KindFloat
	// KindPercent is a number, with or without a % after it.
	KindPercent
	// KindFloatOrPercent is a number in millimetres, or a percent of
	// another setting when a % follows it.
	KindFloatOrPercent
	// KindEnum is one of a list of names.
	KindEnum
	// KindString is text, such as G-code or a note.
	KindString
	// KindPoint is a point or a list of points, such as the bed's shape.
	KindPoint
)

// Scope says where a setting may be changed.
type Scope int

// The scopes of PrusaSlicer's config classes.
const (
	// ScopeObject is a setting of PrintObjectConfig, which an object may
	// change and a part of it may not.
	ScopeObject Scope = iota + 1
	// ScopeRegion is a setting of PrintRegionConfig, which an object and
	// each of its parts may change.
	ScopeRegion
)

// Section is the preset a setting is kept in.
type Section int

// The presets of an FFF printer.
const (
	// SectionPrint is a setting of a print preset, the quality.
	SectionPrint Section = iota + 1
	// SectionFilament is a setting of a filament preset.
	SectionFilament
	// SectionPrinter is a setting of a printer preset, which only an
	// operator changes.
	SectionPrinter
)

// Mode is the least detailed mode of PrusaSlicer's tabs that shows a setting.
type Mode int

// PrusaSlicer's three modes.
const (
	ModeSimple Mode = iota + 1
	ModeAdvanced
	ModeExpert
)

// Option is one setting, as PrusaSlicer defines it.
type Option struct {
	Kind Kind
	// Vector says the setting holds a value for each extruder, written
	// with commas between them.
	Vector bool
	// Nullable says the setting may be nil, which leaves the printer's
	// value of the setting in force.
	Nullable bool
	// PerExtruder says the list holds one value for each extruder, where a
	// list such as the machine limits holds one for each mode.
	PerExtruder bool
	// Scope is set for a setting an object or a part may change.
	Scope Scope
	// Section is the preset the setting is kept in.
	Section Section
	// Safe says a person may change the setting in a job.
	Safe bool
	Mode Mode
	// OnTab says PrusaSlicer's Print or Filament tab draws the setting.
	OnTab  bool
	HasMin bool
	Min    float64
	HasMax bool
	Max    float64
	// Values are the names a KindEnum setting takes.
	Values []string
	// Default is the value PrusaSlicer starts from, when HasDefault is set.
	Default    string
	HasDefault bool
}

// Lookup answers the definition of one setting an object or a part may
// change, and false for any other name.
func Lookup(key string) (Option, bool) {
	option, found := table[key]
	if !found || option.Scope == 0 {
		return Option{}, false
	}

	return option, true
}

// Keys counts the settings an object or a part may change.
func Keys() int {
	count := 0

	for _, option := range table {
		if option.Scope != 0 {
			count++
		}
	}

	return count
}

// Setting answers the definition of any setting of a print, filament or
// printer preset.
func Setting(key string) (Option, bool) {
	option, found := table[key]
	if !found || option.Section == 0 {
		return Option{}, false
	}

	return option, true
}

// SectionOf answers the preset a setting is kept in, and 0 for a name no
// preset holds.
func SectionOf(key string) Section {
	return table[key].Section
}

// Where names what a setting is written on.
type Where int

// The places a setting may be written.
const (
	// OnObject is an object's own settings.
	OnObject Where = iota + 1
	// OnPart is the settings of a part or a modifier of an object.
	OnPart
)

// ErrSetting is a setting PrusaSlicer does not read where it is written, or
// a value it does not read. The message names the setting and says why.
var ErrSetting = errors.New("the setting is not one PrusaSlicer reads there")

// maxValueBytes bounds a value. The longest value an object setting takes is
// a number or one of a few names.
const maxValueBytes = 64

var (
	wholeNumber = regexp.MustCompile(`^-?[0-9]+$`)
	realNumber  = regexp.MustCompile(`^-?([0-9]+\.?[0-9]*|\.[0-9]+)$`)
)

// Check holds one setting to PrusaSlicer's definition of it. It refuses a
// name PrusaSlicer does not know, a name it knows but does not read on an
// object or a part, and a value of the wrong kind or out of bounds.
func Check(where Where, key, value string) error {
	option, found := Lookup(key)

	switch {
	case !found:
		return fmt.Errorf("%w: PrusaSlicer %s has no setting %q that an object or a part may change",
			ErrSetting, SourceVersion, key)
	case where == OnPart && option.Scope == ScopeObject:
		return fmt.Errorf("%w: %s is a setting of the whole object, and a part or a modifier cannot change it",
			ErrSetting, key)
	case len(value) > maxValueBytes:
		return fmt.Errorf("%w: the value of %s is longer than %d bytes", ErrSetting, key, maxValueBytes)
	}

	return option.check(key, strings.TrimSpace(value))
}

func (o Option) check(key, value string) error {
	switch o.Kind {
	case KindBool:
		if value != "0" && value != "1" {
			return fmt.Errorf("%w: %s takes 1 or 0, and the value is %q", ErrSetting, key, value)
		}

		return nil
	case KindEnum:
		if !slices.Contains(o.Values, value) {
			return fmt.Errorf("%w: %s takes one of %s, and the value is %q",
				ErrSetting, key, strings.Join(o.Values, ", "), value)
		}

		return nil
	case KindString, KindPoint:
		return fmt.Errorf("%w: %s is text, which this module does not take", ErrSetting, key)
	case KindInt, KindFloat, KindPercent, KindFloatOrPercent:
	}

	number, err := o.number(key, value)
	if err != nil {
		return err
	}

	if (o.HasMin && number < o.Min) || (o.HasMax && number > o.Max) {
		return fmt.Errorf("%w: %s is from %s to %s, and the value is %s", ErrSetting, key,
			o.bound(o.HasMin, o.Min), o.bound(o.HasMax, o.Max), strconv.FormatFloat(number, 'g', -1, 64))
	}

	return nil
}

// number reads a value of a kind that is a number, in the forms PrusaSlicer
// writes it. A percent is held to its bounds without its % sign.
func (o Option) number(key, value string) (float64, error) {
	pattern, kind := realNumber, "a number"

	switch o.Kind {
	case KindInt:
		pattern, kind = wholeNumber, "a whole number"
	case KindPercent, KindFloatOrPercent:
		value, kind = strings.TrimSuffix(value, "%"), "a number or a percent"
	case KindBool, KindEnum, KindFloat, KindString, KindPoint:
	}

	number, err := strconv.ParseFloat(value, 64)
	if !pattern.MatchString(value) || err != nil || math.IsInf(number, 0) {
		return 0, fmt.Errorf("%w: %s takes %s, and the value is %q", ErrSetting, key, kind, value)
	}

	// PrusaSlicer reads a whole number into a C int, which holds 32 bits.
	if o.Kind == KindInt && (number < math.MinInt32 || number > math.MaxInt32) {
		return 0, fmt.Errorf("%w: %s takes a whole number from %d to %d, and the value is %s",
			ErrSetting, key, math.MinInt32, math.MaxInt32, value)
	}

	return number, nil
}

func (o Option) bound(has bool, value float64) string {
	if !has {
		return "any"
	}

	return strconv.FormatFloat(value, 'g', -1, 64)
}

// maxOverrideBytes bounds the value of a setting a person sets for a job. A
// list setting holds one value for each extruder.
const maxOverrideBytes = 128

// ExtruderIndex says a setting names an extruder by its number, which the
// printer preset has to have.
func ExtruderIndex(key string) bool {
	switch key {
	case "extruder", "perimeter_extruder", "infill_extruder", "solid_infill_extruder",
		"support_material_extruder", "support_material_interface_extruder", "wipe_tower_extruder",
		"bed_temperature_extruder":
		return true
	}

	return false
}

// CheckOverride holds a setting a person sets for one job to PrusaSlicer's
// definition. Only a setting of a print or filament preset that is a number,
// a switch or a choice may be set: never a text, which is where G-code,
// scripts and file names are, and never a printer setting, which is the
// operator's.
func CheckOverride(key, value string) error {
	_, err := CanonicalOverride(key, value)

	return err
}

// CanonicalOverride checks a setting as CheckOverride does and answers its
// value as the config is written with it. A value holds no space, no control
// character and no equals sign, so it cannot add a line or a key to the
// config.
func CanonicalOverride(key, value string) (string, error) {
	option, found := table[key]

	switch {
	case !found || option.Section == 0:
		return "", fmt.Errorf("%w: PrusaSlicer %s has no preset setting %q", ErrSetting, SourceVersion, key)
	case option.Section == SectionPrinter:
		return "", fmt.Errorf("%w: %s is a setting of the printer preset, which only an operator changes",
			ErrSetting, key)
	case !option.Safe:
		return "", fmt.Errorf("%w: %s is a setting this module does not let a job change", ErrSetting, key)
	case len(value) > maxOverrideBytes:
		return "", fmt.Errorf("%w: the value of %s is longer than %d bytes", ErrSetting, key, maxOverrideBytes)
	case strings.ContainsFunc(value, func(r rune) bool { return r < ' ' || r == 0x7f || r == '=' }):
		return "", fmt.Errorf("%w: the value of %s holds a control character or =", ErrSetting, key)
	}

	items := []string{value}
	if option.Vector {
		// PrusaSlicer reads a list with spaces around its items, as 1, 0.
		items = strings.Split(value, ",")
		for i, item := range items {
			items[i] = strings.Trim(item, " ")
		}
	}

	for i, item := range items {
		if strings.Contains(item, " ") {
			return "", fmt.Errorf("%w: the value of %s holds a space", ErrSetting, key)
		}

		if option.Nullable && item == "nil" {
			continue
		}

		if err := option.check(key, item); err != nil {
			return "", err
		}

		items[i] = option.canonical(item)
	}

	return strings.Join(items, ","), nil
}

// canonical writes a checked value the way PrusaSlicer writes it: a number
// without its leading zeros or a trailing point, and a percent with its %.
func (o Option) canonical(value string) string {
	switch o.Kind {
	case KindInt, KindFloat, KindPercent, KindFloatOrPercent:
	case KindBool, KindEnum, KindString, KindPoint:
		return value
	}

	percent := strings.HasSuffix(value, "%")

	number, err := strconv.ParseFloat(strings.TrimSuffix(value, "%"), 64)
	if err != nil {
		return value
	}

	text := strconv.FormatFloat(number, 'f', -1, 64)
	if o.Kind == KindPercent || (o.Kind == KindFloatOrPercent && percent) {
		text += "%"
	}

	return text
}

// SafeKeys lists, sorted, the settings of a preset a person may change in a
// job.
func SafeKeys(section Section) []string {
	var keys []string

	for key, option := range table {
		if option.Safe && option.Section == section {
			keys = append(keys, key)
		}
	}

	slices.Sort(keys)

	return keys
}
