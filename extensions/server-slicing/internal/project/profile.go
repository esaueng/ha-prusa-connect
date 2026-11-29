package project

import (
	"context"
	"errors"
	"fmt"
	"os"
	"strings"
	"unicode/utf8"

	"github.com/prusa3d/threemf/threemf"
)

// UnprintableError reports a project that marks one of its objects as not
// to print. A project sliced with a saved profile prints every object it
// holds, so the module refuses it rather than leave the object out.
type UnprintableError struct {
	// Name is the object's name, which may be empty.
	Name string
}

func (e *UnprintableError) Error() string {
	return fmt.Sprintf("the object %q is marked not to print, and a project sliced with a saved profile "+
		"prints every object it holds", e.Name)
}

// ForProfile prepares a project for a job that names a saved profile. It
// writes to dst a copy that holds the objects, their parts and their own
// settings, and nothing else a slicer reads as settings: the project's print,
// filament and printer settings, its bed, its custom G-code and its layer
// ranges are dropped, so every setting comes from the profile or from an
// object (ADR-20261129-rt6). The copy is read back, and a project that marks
// an object as not to print is refused.
func ForProfile(ctx context.Context, src, dst string, limits threemf.Limits) (Prepared, error) {
	file, err := os.Open(src)
	if err != nil {
		return Prepared{}, fmt.Errorf("open the project: %w", err)
	}

	defer func() { _ = file.Close() }() // read-only

	info, err := file.Stat()
	if err != nil {
		return Prepared{}, fmt.Errorf("open the project: %w", err)
	}

	out, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return Prepared{}, fmt.Errorf("make the prepared project: %w", err)
	}

	err = threemf.GeometryOnly(ctx, out, file, info.Size(), limits)

	// A full disk can report itself on Close alone.
	if closeErr := out.Close(); err == nil && closeErr != nil {
		err = fmt.Errorf("write the prepared project: %w", closeErr)
	}

	switch {
	case errors.Is(err, threemf.ErrFormat), errors.Is(err, threemf.ErrLimit):
		return Prepared{}, fmt.Errorf("%w: %w", ErrNotAProject, err)
	case err != nil:
		return Prepared{}, fmt.Errorf("prepare the project: %w", err)
	}

	read, err := readPrepared(ctx, dst, limits)
	if err != nil {
		return Prepared{}, fmt.Errorf("%w: %w", ErrNotAProject, err)
	}

	for _, object := range read.Objects {
		for _, instance := range object.Instances {
			if !instance.Printable {
				return Prepared{}, &UnprintableError{Name: object.Name}
			}
		}
	}

	return Prepared{Path: dst, Project: read}, nil
}

// Labelled counts the placed copies of the objects a sliced file labels:
// those of each object with a model part. An object of modifiers alone
// prints nothing and has no label.
func (p Prepared) Labelled() int {
	count := 0
	for _, object := range p.printedObjects() {
		count += len(object.Instances)
	}

	return count
}

// Missing names the placed copies of the objects of a prepared project
// whose labels a sliced file lacks. A label is matched by the name
// PrusaSlicer gives it (LabelObjects.cpp): the object's name cut to 60
// bytes, with " (Instance n)" after it when the object has more than one
// copy, and Klipper's banned characters replaced when klipper is set. The
// names are counted, so two objects of one name need two labels.
func (p Prepared) Missing(labels []threemf.LabelledObject, klipper bool) []string {
	left := map[string]int{}
	for _, label := range labels {
		left[label.Name]++
	}

	var missing []string

	for _, object := range p.printedObjects() {
		for i := range object.Instances {
			name := labelName(object.Name, i+1, len(object.Instances) > 1, klipper)
			if left[name] > 0 {
				left[name]--

				continue
			}

			missing = append(missing, name)
		}
	}

	return missing
}

// printedObjects are the objects of a prepared project with a model part.
func (p Prepared) printedObjects() []threemf.Object {
	if p.Project == nil {
		return nil
	}

	var out []threemf.Object

	for _, object := range p.Project.Objects {
		for _, part := range object.Parts {
			if part.Type == threemf.PartModel {
				out = append(out, object)

				break
			}
		}
	}

	return out
}

// labelNameBytes is where PrusaSlicer cuts an object's name in a label.
const labelNameBytes = 60

// klipperBanned are the characters PrusaSlicer replaces in a Klipper label.
const klipperBanned = "\b\t\n\v\f\r \"#%&'*-./:;<>\\"

// labelName is the name PrusaSlicer 2.9 gives one copy of an object in the
// firmware label style.
func labelName(name string, instance int, more, klipper bool) string {
	if len(name) > labelNameBytes {
		cut := labelNameBytes
		for cut > 0 && !utf8.RuneStart(name[cut]) {
			cut--
		}

		name = name[:cut] + "..."
	}

	if more {
		name += fmt.Sprintf(" (Instance %d)", instance)
	}

	if klipper {
		name = strings.Map(func(r rune) rune {
			if r < utf8.RuneSelf && strings.ContainsRune(klipperBanned, r) {
				return '_'
			}

			return r
		}, name)
	}

	return name
}
