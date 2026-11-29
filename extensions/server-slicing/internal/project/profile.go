package project

import (
	"context"
	"errors"
	"fmt"
	"os"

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

// Instances counts the placed copies of the objects of a prepared project.
func (p Prepared) Instances() int {
	if p.Project == nil {
		return 0
	}

	count := 0
	for _, object := range p.Project.Objects {
		count += len(object.Instances)
	}

	return count
}

// Missing names the objects of a prepared project that the labels of a
// sliced file do not account for, one name for each placed copy.
func (p Prepared) Missing(labels []threemf.LabelledObject) []string {
	if p.Project == nil {
		return nil
	}

	printed := map[threemf.InstanceRef]bool{}
	for _, match := range p.Labels(labels) {
		printed[match.Instance] = true
	}

	var missing []string

	for o, object := range p.Project.Objects {
		for i := range object.Instances {
			if !printed[threemf.InstanceRef{Object: o, Instance: i}] {
				missing = append(missing, object.Name)
			}
		}
	}

	return missing
}
