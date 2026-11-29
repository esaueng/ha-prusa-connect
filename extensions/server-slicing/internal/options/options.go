// Package options knows the settings a PrusaSlicer object, and a part of an
// object, may change, and checks a value against PrusaSlicer's own
// definition of the setting.
//
// The table is generated from PrusaSlicer's config definitions at one release
// tag (generate.go), never written by hand. PrusaSlicer stops reading a
// project when an object names a setting it does not know, so a job is
// refused here first, with a message that names the object and the setting.
package options

//go:generate go run generate.go -version 2.9.2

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

// Option is one setting, as PrusaSlicer defines it.
type Option struct {
	Kind   Kind
	Scope  Scope
	HasMin bool
	Min    float64
	HasMax bool
	Max    float64
	// Values are the names a KindEnum setting takes.
	Values []string
}

// Lookup answers the definition of one setting an object or a part may
// change, and false for any other name.
func Lookup(key string) (Option, bool) {
	option, found := table[key]

	return option, found
}

// Keys counts the settings in the table.
func Keys() int { return len(table) }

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
	option, found := table[key]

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
	case KindBool, KindEnum, KindFloat:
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
