package threemf_test

import (
	"archive/zip"
	"bytes"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"os"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/prusa3d/threemf/threemf"
)

var paintAttribute = regexp.MustCompile(`slic3rpe:custom_(supports|seam)="[^"]*"`)

func modelOf(t *testing.T, project []byte) string {
	t.Helper()

	reader, err := zip.NewReader(bytes.NewReader(project), int64(len(project)))
	if err != nil {
		t.Fatal(err)
	}

	file, err := reader.Open("3D/3dmodel.model")
	if err != nil {
		t.Fatal(err)
	}

	data, err := io.ReadAll(file)
	if err != nil {
		t.Fatal(err)
	}

	return string(data)
}

// The copy a slicer is given with a saved profile keeps the support and seam
// painting PrusaSlicer wrote, triangle for triangle.
func TestGeometryOnlyKeepsThePaintPrusaSlicerWrote(t *testing.T) {
	t.Parallel()

	for _, name := range []string{"box", "ball"} {
		project, err := os.ReadFile("testdata/paint/prusaslicer-2.9.2-paint-" + name + ".3mf")
		if err != nil {
			t.Fatal(err)
		}

		var out bytes.Buffer
		if err = threemf.GeometryOnly(t.Context(), &out, bytes.NewReader(project), int64(len(project)),
			threemf.Limits{}); err != nil {
			t.Fatalf("GeometryOnly(%s): %v", name, err)
		}

		want := paintAttribute.FindAllString(modelOf(t, project), -1)
		got := paintAttribute.FindAllString(modelOf(t, out.Bytes()), -1)

		if len(want) == 0 || !slices.Equal(got, want) {
			t.Fatalf("the copy of %s keeps %d painted triangles of %d", name, len(got), len(want))
		}
	}
}

// paintedPlate is one object of two boxes: a model part, triangles 0 to
// 11, and a volume of the given type, triangles 12 to 23. The paint goes on
// the triangles named.
func paintedPlate(t *testing.T, second string, paint map[int]string) []byte {
	t.Helper()

	var model strings.Builder

	model.WriteString(`<?xml version="1.0" encoding="UTF-8"?>` +
		`<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" ` +
		`xmlns:slic3rpe="http://schemas.slic3r.org/3mf/2017/06">` +
		`<metadata name="slic3rpe:Version3mf">1</metadata><resources><object id="1" type="model"><mesh><vertices>`)

	for box := range 2 {
		for corner := range 8 {
			fmt.Fprintf(&model, `<vertex x="%d" y="%d" z="%d"/>`,
				box*30+corner&1*20, corner>>1&1*20, corner>>2&1*20)
		}
	}

	model.WriteString(`</vertices><triangles>`)

	faces := [12][3]int{
		{0, 2, 1}, {1, 2, 3}, {4, 5, 6}, {5, 7, 6}, {0, 1, 4}, {1, 5, 4},
		{2, 6, 3}, {3, 6, 7}, {0, 4, 2}, {2, 4, 6}, {1, 3, 5}, {3, 7, 5},
	}

	for box := range 2 {
		for i, f := range faces {
			index := box*12 + i
			fmt.Fprintf(&model, `<triangle v1="%d" v2="%d" v3="%d"`, f[0]+box*8, f[1]+box*8, f[2]+box*8)

			if text, ok := paint[index]; ok {
				model.WriteString(" " + text)
			}

			model.WriteString("/>")
		}
	}

	model.WriteString(`</triangles></mesh></object></resources>` +
		`<build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 50 50 0"/></build></model>`)

	config := `<?xml version="1.0" encoding="UTF-8"?><config><object id="1" instances_count="1">` +
		`<metadata type="object" key="name" value="Tee"/>` +
		`<volume firstid="0" lastid="11"><metadata type="volume" key="volume_type" value="ModelPart"/></volume>` +
		`<volume firstid="12" lastid="23">` + second + `</volume></object></config>`

	return zipOf(t,
		entry{"_rels/.rels", rootRelationships("/3D/3dmodel.model")},
		entry{"3D/3dmodel.model", model.String()},
		entry{"Metadata/Slic3r_PE_model.config", config},
	)
}

func geometryOnly(t *testing.T, project []byte) error {
	t.Helper()

	return threemf.GeometryOnly(t.Context(), &bytes.Buffer{}, bytes.NewReader(project), int64(len(project)),
		threemf.Limits{})
}

func TestGeometryOnlyTakesPaintOnAModelPart(t *testing.T) {
	t.Parallel()

	enforcer := `<metadata type="volume" key="volume_type" value="SupportEnforcer"/>`
	project := paintedPlate(t, enforcer, map[int]string{
		0:  `slic3rpe:custom_supports="4"`,
		3:  `slic3rpe:custom_supports="481" slic3rpe:custom_seam="8"`,
		11: `slic3rpe:custom_seam=""`,
		// PrusaSlicer reads only the slic3rpe prefix, so another one is not
		// its painting and nobody checks it.
		12: `other:custom_supports="zz"`,
	})

	if err := geometryOnly(t, project); err != nil {
		t.Fatalf("GeometryOnly = %v for paint on a model part", err)
	}
}

func TestGeometryOnlyRefusesPaintPrusaSlicerMisreads(t *testing.T) {
	t.Parallel()

	enforcer := `<metadata type="volume" key="volume_type" value="SupportEnforcer"/>`

	cases := []struct {
		name      string
		paint     map[int]string
		triangle  int
		attribute string
	}{
		{"a lower-case digit", map[int]string{5: `slic3rpe:custom_supports="00a"`}, 5, "slic3rpe:custom_supports"},
		{"a split with a child missing", map[int]string{7: `slic3rpe:custom_seam="41"`}, 7, "slic3rpe:custom_seam"},
		{"a state above blocking", map[int]string{2: `slic3rpe:custom_supports="C"`}, 2, "slic3rpe:custom_supports"},
	}

	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()

			err := geometryOnly(t, paintedPlate(t, enforcer, c.paint))

			var painted *threemf.PaintError
			if !errors.As(err, &painted) || !errors.Is(err, threemf.ErrFormat) {
				t.Fatalf("GeometryOnly = %v, and it is a *PaintError", err)
			}

			if painted.Triangle != c.triangle || painted.Attribute != c.attribute || painted.Name != "Tee" {
				t.Fatalf("the error names triangle %d, %s of %q: %v", painted.Triangle, painted.Attribute,
					painted.Name, err)
			}
		})
	}
}

// geometryOnlyModel answers the model of the copy GeometryOnly writes.
func geometryOnlyModel(t *testing.T, project []byte) string {
	t.Helper()

	var out bytes.Buffer
	if err := threemf.GeometryOnly(t.Context(), &out, bytes.NewReader(project), int64(len(project)),
		threemf.Limits{}); err != nil {
		t.Fatalf("GeometryOnly: %v", err)
	}

	return modelOf(t, out.Bytes())
}

// PrusaSlicer reads paint on a modifier or a support volume and slices
// without it; a part turned into a modifier keeps its paint when the project
// is saved. The copy takes such a project and leaves that paint out, and
// keeps the paint of the model part, broken paint on the other volume
// included, which PrusaSlicer never slices with.
func TestGeometryOnlyLeavesOutThePaintOfVolumesThatAreNoPart(t *testing.T) {
	t.Parallel()

	partPaint := `slic3rpe:custom_supports="481" slic3rpe:custom_seam="8"`

	cases := []struct {
		name, second string
		lastID       string
	}{
		{"a support enforcer", `<metadata type="volume" key="volume_type" value="SupportEnforcer"/>`, ""},
		{"a modifier of the old kind", `<metadata type="volume" key="modifier" value="1"/>`, ""},
		{"a part turned into a modifier", `<metadata type="volume" key="volume_type" value="ModelPart"/>` +
			`<metadata type="volume" key="volume_type" value="ParameterModifier"/>`, ""},
		{"triangles after the last volume", `<metadata type="volume" key="volume_type" value="SupportEnforcer"/>`,
			`lastid="22"`},
	}

	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()

			project := paintedPlate(t, c.second, map[int]string{
				3:  partPaint,
				13: `slic3rpe:custom_supports="4"`,
				20: `slic3rpe:custom_seam="41"`,
				23: `slic3rpe:custom_supports="8" slic3rpe:custom_seam='4'`,
			})
			if c.lastID != "" {
				// PrusaSlicer reads no volume for a triangle the config leaves out.
				project = replaceEntry(t, project, "Metadata/Slic3r_PE_model.config", `lastid="23"`, c.lastID)
			}

			model := geometryOnlyModel(t, project)

			if got := paintAttribute.FindAllString(model, -1); len(got) != 2 ||
				!strings.Contains(model, `<triangle v1="5" v2="7" v3="6" `+partPaint+`/>`) {
				t.Fatalf("the copy keeps the paint %v, and it keeps the model part's alone", got)
			}

			if !strings.Contains(model, `<triangle v1="9" v2="10" v3="11"/>`) {
				t.Errorf("the other volume's triangle 13 lost more than its paint:\n%s", model)
			}
		})
	}
}

// PrusaSlicer reads a volume_type it does not know, "0" among them, as a
// model part, and so does the copy.
func TestGeometryOnlyKeepsThePaintOfALegacyModelPart(t *testing.T) {
	t.Parallel()

	for _, value := range []string{"0", "Text"} {
		second := `<metadata type="volume" key="volume_type" value="` + value + `"/>`
		model := geometryOnlyModel(t, paintedPlate(t, second, map[int]string{14: `slic3rpe:custom_seam="4"`}))

		if !strings.Contains(model, `slic3rpe:custom_seam="4"`) {
			t.Errorf("volume_type %q: the copy left out the paint of a model part", value)
		}
	}
}

// Volumes may share triangles, and PrusaSlicer reads each volume's painting
// from its own range (3mf.cpp), so a triangle a model part takes keeps its
// painting though a modifier takes it too.
func TestGeometryOnlyKeepsThePaintOfATriangleAModelPartShares(t *testing.T) {
	t.Parallel()

	project := paintedPlate(t, `<metadata type="volume" key="volume_type" value="ModelPart"/>`, map[int]string{
		3:  `slic3rpe:custom_supports="4"`,
		14: `slic3rpe:custom_seam="8"`,
	})
	// A modifier over every triangle, read before the model part of 12 to 23.
	project = replaceEntry(t, project, "Metadata/Slic3r_PE_model.config",
		`<volume firstid="0" lastid="11"><metadata type="volume" key="volume_type" value="ModelPart"/>`,
		`<volume firstid="0" lastid="23"><metadata type="volume" key="volume_type" value="ParameterModifier"/>`)

	model := geometryOnlyModel(t, project)
	if got := paintAttribute.FindAllString(model, -1); !slices.Equal(got, []string{`slic3rpe:custom_seam="8"`}) {
		t.Errorf("the copy keeps the paint %v, and it keeps the shared triangle's alone", got)
	}
}

// The painting is taken off a tag by its parsed attributes, so an attribute
// whose quoted text reads like painting is kept as it was.
func TestGeometryOnlyKeepsAnAttributeThatQuotesPainting(t *testing.T) {
	t.Parallel()

	// The note as written, and as it reads.
	note, read := ` slic3rpe:custom_seam="4" &amp; `, ` slic3rpe:custom_seam="4" & `
	project := paintedPlate(t, `<metadata type="volume" key="volume_type" value="SupportEnforcer"/>`, map[int]string{
		13: `p:note='` + note + `' slic3rpe:custom_supports="4"`,
	})
	project = replaceEntry(t, project, "3D/3dmodel.model", `xmlns:slic3rpe=`, `xmlns:p="urn:note" xmlns:slic3rpe=`)

	model := geometryOnlyModel(t, project)
	dec := xml.NewDecoder(strings.NewReader(model))
	triangles := 0

	for {
		tok, err := dec.RawToken()
		if errors.Is(err, io.EOF) {
			break
		}

		if err != nil {
			t.Fatalf("the copy does not read as XML: %v\n%s", err, model)
		}

		start, ok := tok.(xml.StartElement)
		if !ok || start.Name.Local != "triangle" {
			continue
		}

		if triangles++; triangles != 14 {
			continue
		}

		want := []xml.Attr{
			{Name: xml.Name{Local: "v1"}, Value: "9"}, {Name: xml.Name{Local: "v2"}, Value: "10"},
			{Name: xml.Name{Local: "v3"}, Value: "11"}, {Name: xml.Name{Space: "p", Local: "note"}, Value: read},
		}
		if !slices.Equal(start.Attr, want) {
			t.Errorf("triangle 13 reads %v, want %v", start.Attr, want)
		}
	}

	if triangles != 24 {
		t.Errorf("the copy has %d triangles, want 24", triangles)
	}
}

// The painting is taken out of a tag and every other byte of it stays as
// written: tabs, line breaks, references and both kinds of quotes.
func TestGeometryOnlyKeepsTheOtherAttributesOfAStrippedTagByteForByte(t *testing.T) {
	t.Parallel()

	written := "p:a=\"x&#9;y\tz\"\n\tslic3rpe:custom_supports='4' p:b='say \"hi\" &amp; &lt;\n'" +
		"\tslic3rpe:custom_seam=\"8\" "
	project := paintedPlate(t, `<metadata type="volume" key="volume_type" value="SupportEnforcer"/>`,
		map[int]string{13: written})
	project = replaceEntry(t, project, "3D/3dmodel.model", `xmlns:slic3rpe=`, `xmlns:p="urn:note" xmlns:slic3rpe=`)

	want := "<triangle v1=\"9\" v2=\"10\" v3=\"11\" p:a=\"x&#9;y\tz\" p:b='say \"hi\" &amp; &lt;\n' />"
	if model := geometryOnlyModel(t, project); !strings.Contains(model, want) {
		t.Errorf("the copy does not hold the tag as written, painting left out:\n%s", model)
	}
}

func replaceEntry(t *testing.T, project []byte, name, old, replacement string) []byte {
	t.Helper()

	reader, err := zip.NewReader(bytes.NewReader(project), int64(len(project)))
	if err != nil {
		t.Fatal(err)
	}

	entries := make([]entry, 0, len(reader.File))

	for _, f := range reader.File {
		file, openErr := f.Open()
		if openErr != nil {
			t.Fatal(openErr)
		}

		data, readErr := io.ReadAll(file)
		if readErr != nil {
			t.Fatal(readErr)
		}

		text := string(data)
		if f.Name == name {
			if !strings.Contains(text, old) {
				t.Fatalf("%s holds no %q", name, old)
			}

			text = strings.Replace(text, old, replacement, 1)
		}

		entries = append(entries, entry{f.Name, text})
	}

	return zipOf(t, entries...)
}

// A project sliced with its own settings is rewritten, not copied, and the
// painting is checked on that path too.
func TestRewriteKeepsPaintAndRefusesPaintPrusaSlicerMisreads(t *testing.T) {
	t.Parallel()

	project, err := os.ReadFile("testdata/paint/prusaslicer-2.9.2-paint-box.3mf")
	if err != nil {
		t.Fatal(err)
	}

	out := rewrite(t, project, read(t, project), threemf.Selection{})

	want := paintAttribute.FindAllString(modelOf(t, project), -1)
	if got := paintAttribute.FindAllString(modelOf(t, out), -1); len(want) == 0 || !slices.Equal(got, want) {
		t.Fatalf("the rewritten project keeps %d painted triangles of %d", len(got), len(want))
	}

	broken := replaceEntry(t, project, "3D/3dmodel.model", `slic3rpe:custom_supports="4"`,
		`slic3rpe:custom_supports="4C"`)

	err = threemf.Rewrite(t.Context(), io.Discard, bytes.NewReader(broken), int64(len(broken)), read(t, broken),
		threemf.Selection{}, threemf.Limits{})

	var painted *threemf.PaintError
	if !errors.As(err, &painted) || painted.Attribute != "slic3rpe:custom_supports" {
		t.Fatalf("Rewrite = %v, and it refuses the paint with a *PaintError", err)
	}
}

// A project sliced with its own settings is rewritten for PrusaSlicer, which
// reads the painting of a modifier and slices without it, so Rewrite takes
// it as it is.
func TestRewriteTakesPaintOnAModifier(t *testing.T) {
	t.Parallel()

	project := paintedPlate(t, `<metadata type="volume" key="modifier" value="1"/>`,
		map[int]string{20: `slic3rpe:custom_seam="4"`})
	project = replaceEntry(t, project, "3D/3dmodel.model", `<metadata name="slic3rpe:Version3mf">1</metadata>`,
		`<metadata name="slic3rpe:Version3mf">1</metadata><metadata name="Application">PrusaSlicer-2.9.2</metadata>`)

	out := rewrite(t, project, read(t, project), threemf.Selection{})
	if !strings.Contains(modelOf(t, out), `slic3rpe:custom_seam="4"`) {
		t.Fatal("the rewritten project lost the modifier's paint")
	}
}
