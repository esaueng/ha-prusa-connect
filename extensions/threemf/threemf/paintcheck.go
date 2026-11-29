package threemf

import (
	"bytes"
	"context"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"strconv"
	"strings"
)

// PaintError reports support or seam painting that PrusaSlicer would
// misread: an encoding TriangleSelector::deserialize does not read, or paint
// on a triangle of a volume that is not a model part.
type PaintError struct {
	// Object is the id of the object in its model file, and Name its name
	// from the model config, which may be empty.
	Object int
	Name   string
	// Triangle counts the triangles of the object's mesh from zero.
	Triangle int
	// Attribute is slic3rpe:custom_supports or slic3rpe:custom_seam.
	Attribute string
	Reason    string
}

func (e *PaintError) Error() string {
	what := "support painting"
	if e.Attribute == paintSeamAttr {
		what = "seam painting"
	}

	object := strconv.Itoa(e.Object)
	if e.Name != "" {
		object = strconv.Quote(e.Name)
	}

	return fmt.Sprintf("the %s of triangle %d of the object %s does not read: %s", what, e.Triangle, object, e.Reason)
}

// Unwrap makes a PaintError an ErrFormat as well.
func (e *PaintError) Unwrap() error { return ErrFormat }

// The attributes PrusaSlicer 2 reads support and seam painting from. Its
// reader compares the names as written, prefix and all (3mf.cpp).
const (
	paintPrefix      = "slic3rpe"
	paintSupportAttr = "slic3rpe:custom_supports"
	paintSeamAttr    = "slic3rpe:custom_seam"
)

// volumeKinds names the type of each volume of the objects of the model
// config, by object id: true for a model part.
type volumeKinds map[int][]volumeKind

type volumeKind struct {
	first, last int
	part        bool
	name        string
}

// kindsOf reads the type of every volume the way 3mf.cpp applies the
// metadata: "modifier" set to 1 makes a modifier, and "volume_type" names
// the type, the later entry winning.
func kindsOf(objects []configObject) (volumeKinds, map[int]string) {
	kinds := volumeKinds{}
	names := map[int]string{}

	for _, object := range objects {
		for _, entry := range object.metadata {
			if entry.Key == "name" {
				names[object.id] = entry.Value
			}
		}

		for _, volume := range object.volumes {
			kind := volumeKind{first: volume.first, last: volume.last, part: true}

			for _, entry := range volume.metadata {
				switch entry.Key {
				case "modifier":
					if entry.Value == "1" {
						kind.part = false
					}
				case "volume_type":
					kind.part = entry.Value == "ModelPart"
				case "name":
					kind.name = entry.Value
				}
			}

			kinds[object.id] = append(kinds[object.id], kind)
		}
	}

	return kinds, names
}

// partAt reports whether triangle index of the object is in a model part.
// An object the model config does not divide into volumes is one model part.
func (k volumeKinds) partAt(object, index int) bool {
	volumes, ok := k[object]
	if !ok || len(volumes) == 0 {
		return true
	}

	for _, volume := range volumes {
		if index >= volume.first && index <= volume.last {
			return volume.part
		}
	}

	return false
}

// checkModelPaint reads the triangles of every model file and refuses
// support or seam painting PrusaSlicer would misread. The model config
// divides the objects of the root model into volumes; an object of another
// model file is one model part.
func checkModelPaint(ctx context.Context, models []keptEntry, root string, objects []configObject) error {
	kinds, names := kindsOf(objects)

	for _, model := range models {
		var err error
		if "/"+model.name == root {
			err = scanPaint(ctx, bytes.NewReader(model.data), kinds, names)
		} else {
			err = scanPaint(ctx, bytes.NewReader(model.data), volumeKinds{}, map[int]string{})
		}

		if err != nil {
			return err
		}
	}

	return nil
}

// checkArchivePaint is checkModelPaint over the entries of an archive, read
// as they stream. A model config that does not read divides no object.
func checkArchivePaint(ctx context.Context, a *archive, root string) error {
	var objects []configObject

	for _, f := range a.zip.File {
		if settingsKind(f.Name) != ps2ModelConfig {
			continue
		}

		data, err := readAll(ctx, f, a.limits.MaxMetadataBytes, "MaxMetadataBytes")
		if err != nil {
			return err
		}

		if objects, err = parsePrusaModelConfig(data); err != nil {
			objects = nil
		}
	}

	kinds, names := kindsOf(objects)
	budget := a.limits.MaxModelBytes

	for _, f := range a.zip.File {
		name := strings.TrimPrefix(strings.ReplaceAll(f.Name, "\\", "/"), "/")
		if !strings.HasSuffix(strings.ToLower(name), ".model") {
			continue
		}

		body, err := f.Open()
		if err != nil {
			return fmt.Errorf("%w: open %s: %w", ErrFormat, f.Name, err)
		}

		limited := &io.LimitedReader{R: body, N: budget}
		if name == strings.TrimPrefix(root, "/") {
			err = scanPaint(ctx, limited, kinds, names)
		} else {
			err = scanPaint(ctx, limited, volumeKinds{}, map[int]string{})
		}

		_ = body.Close() // a reader's Close reports nothing a read did not.

		budget = limited.N
		if err != nil {
			return err
		}
	}

	return nil
}

// scanPaint checks the painted triangles of one model file. The names are
// compared as PrusaSlicer's expat reader compares them, as written.
func scanPaint(ctx context.Context, r io.Reader, kinds volumeKinds, names map[int]string) error {
	dec := xml.NewDecoder(r)

	object, index, tokens := 0, 0, 0

	for {
		if tokens++; tokens%4096 == 0 {
			if err := ctx.Err(); err != nil {
				return err //nolint:wrapcheck // the caller's own cancellation.
			}
		}

		tok, err := dec.RawToken()
		if errors.Is(err, io.EOF) {
			return nil
		}

		if err != nil {
			return fmt.Errorf("%w: a model: %w", ErrFormat, err)
		}

		start, ok := tok.(xml.StartElement)
		if !ok || start.Name.Space != "" {
			continue
		}

		switch start.Name.Local {
		case "object":
			object = atoi(rawAttr(start, "", "id"))
			index = 0
		case "triangle":
			if err = checkTriangle(start, object, index, kinds, names); err != nil {
				return err
			}

			index++
		}
	}
}

func rawAttr(start xml.StartElement, prefix, local string) string {
	for _, a := range start.Attr {
		if a.Name.Space == prefix && a.Name.Local == local {
			return a.Value
		}
	}

	return ""
}

func checkTriangle(start xml.StartElement, object, index int, kinds volumeKinds, names map[int]string) error {
	seen := map[string]bool{}

	for _, a := range start.Attr {
		if a.Name.Space != paintPrefix || a.Name.Local != "custom_supports" && a.Name.Local != "custom_seam" {
			continue
		}

		fail := func(reason string) error {
			return &PaintError{
				Object: object, Name: names[object], Triangle: index,
				Attribute: paintPrefix + ":" + a.Name.Local, Reason: reason,
			}
		}

		if seen[a.Name.Local] {
			return fail("the triangle names it twice")
		}

		seen[a.Name.Local] = true

		if a.Value == "" {
			continue
		}

		if err := checkPaintText(a.Value); err != nil {
			return fail(err.Error())
		}

		if !kinds.partAt(object, index) {
			return fail("the triangle belongs to a modifier, a negative volume or a support volume, " +
				"and only a model part is painted")
		}
	}

	return nil
}
