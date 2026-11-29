package threemf

import (
	"bytes"
	"context"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// PaintError reports support or seam painting that PrusaSlicer would
// misread: an encoding TriangleSelector::deserialize does not read.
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
}

// partType reports whether ModelVolume::type_from_string of PrusaSlicer 2.9
// (Model.cpp) reads a volume_type value as a model part. It reads "1" as a
// modifier, as legacy projects wrote one, and any value it does not know,
// "0" among them, as a model part.
func partType(value string) bool {
	switch value {
	case "1", "NegativeVolume", "ParameterModifier", "SupportEnforcer", "SupportBlocker":
		return false
	}

	return true
}

// kindsOf reads the type of every volume the way 3mf.cpp applies the
// metadata, in order: "modifier" set to 1 makes a modifier, and
// "volume_type" sets the type type_from_string reads.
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
					kind.part = partType(entry.Value)
				}
			}

			kinds[object.id] = append(kinds[object.id], kind)
		}
	}

	return kinds, names
}

// partAt reports whether triangle index of the object is in a model part.
// An object the model config does not divide into volumes is one model part.
// A triangle no volume takes is no part: PrusaSlicer leaves it out.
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

// paintAttribute is one support or seam painting attribute in a triangle's
// tag as written, with the space before it.
var paintAttribute = regexp.MustCompile(`\s+slic3rpe:custom_(?:supports|seam)\s*=\s*(?:"[^"]*"|'[^']*')`)

// keepPartPaint checks the painting of every model file and takes it off the
// triangles of a volume that is not a model part. PrusaSlicer reads paint on
// a modifier or a support volume and never slices with it, and it saves a
// project whose painted part became a modifier with its paint kept. The copy
// leaves that paint out, so nothing but a model part's painting reaches the
// slicer. The model config divides the objects of the root model into
// volumes; an object of another model file is one model part.
func keepPartPaint(ctx context.Context, models []keptEntry, root string, objects []configObject) error {
	kinds, names := kindsOf(objects)

	for at, model := range models {
		scan := paintScan{kinds: volumeKinds{}, names: map[int]string{}, strip: true}
		if "/"+model.name == root {
			scan.kinds, scan.names = kinds, names
		}

		if err := scan.run(ctx, bytes.NewReader(model.data)); err != nil {
			return err
		}

		if len(scan.cuts) > 0 {
			models[at].data = cut(model.data, scan.cuts)
		}
	}

	return nil
}

// cut writes data again with the painting taken out of each tag named.
func cut(data []byte, tags [][2]int64) []byte {
	var out bytes.Buffer

	out.Grow(len(data))

	last := int64(0)
	for _, tag := range tags {
		out.Write(data[last:tag[0]])
		out.Write(paintAttribute.ReplaceAll(data[tag[0]:tag[1]], nil))
		last = tag[1]
	}

	out.Write(data[last:])

	return out.Bytes()
}

// checkArchivePaint checks the painting of every model file of an archive,
// read as it streams, on every triangle: PrusaSlicer reads the painting of
// every volume as it loads the project.
func checkArchivePaint(ctx context.Context, a *archive) error {
	budget := a.limits.MaxModelBytes

	for _, f := range a.zip.File {
		name := strings.ToLower(strings.ReplaceAll(f.Name, "\\", "/"))
		if !strings.HasSuffix(name, ".model") {
			continue
		}

		body, err := f.Open()
		if err != nil {
			return fmt.Errorf("%w: open %s: %w", ErrFormat, f.Name, err)
		}

		limited := &io.LimitedReader{R: body, N: budget}
		scan := paintScan{kinds: volumeKinds{}, names: map[int]string{}}
		err = scan.run(ctx, limited)

		_ = body.Close() // a reader's Close reports nothing a read did not.

		budget = limited.N
		if err != nil {
			return err
		}
	}

	return nil
}

// paintScan reads the triangles of one model file. The names are compared
// as PrusaSlicer's expat reader compares them, as written. With strip, the
// painting of a triangle that is no model part is not checked; its tag goes
// in cuts, by its place in the file.
type paintScan struct {
	kinds volumeKinds
	names map[int]string
	strip bool
	cuts  [][2]int64
}

func (s *paintScan) run(ctx context.Context, r io.Reader) error {
	dec := xml.NewDecoder(r)

	object, index, tokens := 0, 0, 0

	for {
		if tokens++; tokens%4096 == 0 {
			if err := ctx.Err(); err != nil {
				return err //nolint:wrapcheck // the caller's own cancellation.
			}
		}

		from := dec.InputOffset()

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
			if err = s.triangle(start, object, index, [2]int64{from, dec.InputOffset()}); err != nil {
				return err
			}

			index++
		}
	}
}

// triangle checks one triangle, or with strip, notes the tag of a painted
// one that is no model part.
func (s *paintScan) triangle(start xml.StartElement, object, index int, tag [2]int64) error {
	if !s.strip || s.kinds.partAt(object, index) {
		return checkTriangle(start, object, index, s.names)
	}

	if slices.ContainsFunc(start.Attr, isPaint) {
		s.cuts = append(s.cuts, tag)
	}

	return nil
}

func rawAttr(start xml.StartElement, prefix, local string) string {
	for _, a := range start.Attr {
		if a.Name.Space == prefix && a.Name.Local == local {
			return a.Value
		}
	}

	return ""
}

func isPaint(a xml.Attr) bool {
	return a.Name.Space == paintPrefix && (a.Name.Local == "custom_supports" || a.Name.Local == "custom_seam")
}

func checkTriangle(start xml.StartElement, object, index int, names map[int]string) error {
	seen := map[string]bool{}

	for _, a := range start.Attr {
		if !isPaint(a) {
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
	}

	return nil
}
