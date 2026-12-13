package threemf_test

import (
	"archive/zip"
	"bytes"
	"errors"
	"io"
	"os"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/prusa3d/threemf/threemf"
)

// A project carries print settings, custom G-code and a bed of its own. The
// copy for a slicer given a saved profile keeps the objects and their own
// settings, and none of the rest.
func TestGeometryOnlyKeepsTheObjectsAndDropsTheProjectsSettings(t *testing.T) {
	t.Parallel()

	project, err := os.ReadFile("testdata/prusaslicer-2.9.6-multibed.3mf")
	if err != nil {
		t.Fatal(err)
	}

	withExtras := addEntries(t, project,
		entry{"Metadata/Prusa_Slicer_custom_gcode_per_print_z.xml", `<custom_gcodes_per_print_z/>`},
		entry{`metadata\slic3r_pe.config`, "; temperature = 205\n"},
	)

	var out bytes.Buffer
	if err = threemf.GeometryOnly(t.Context(), &out, bytes.NewReader(withExtras), int64(len(withExtras)),
		threemf.Limits{}); err != nil {
		t.Fatalf("GeometryOnly: %v", err)
	}

	names := entryNames(t, out.Bytes())
	want := []string{"3D/3dmodel.model", "Metadata/Slic3r_PE_model.config", "[Content_Types].xml", "_rels/.rels"}
	if !slices.Equal(names, want) {
		t.Fatalf("the copy holds %v, and it holds %v", names, want)
	}

	read, err := threemf.Read(t.Context(), bytes.NewReader(out.Bytes()), int64(out.Len()), threemf.Limits{})
	if err != nil {
		t.Fatalf("the copy does not read: %v", err)
	}

	original, err := threemf.Read(t.Context(), bytes.NewReader(project), int64(len(project)), threemf.Limits{})
	if err != nil {
		t.Fatal(err)
	}

	if len(read.Objects) != len(original.Objects) || read.Objects[0].Name != original.Objects[0].Name {
		t.Fatalf("the copy has %d objects, and the project %d", len(read.Objects), len(original.Objects))
	}
}

func TestGeometryOnlyRefusesAModelConfigNamedTwice(t *testing.T) {
	t.Parallel()

	data := zipOf(t,
		entry{"_rels/.rels", rootRelationships("/3D/3dmodel.model")},
		entry{"3D/3dmodel.model", minimalModel},
		entry{"Metadata/Slic3r_PE_model.config", "<config/>"},
		entry{"metadata/SLIC3R_PE_MODEL.CONFIG", "<config/>"},
	)

	err := threemf.GeometryOnly(t.Context(), &bytes.Buffer{}, bytes.NewReader(data), int64(len(data)), threemf.Limits{})
	if !errors.Is(err, threemf.ErrFormat) {
		t.Fatalf("GeometryOnly = %v, and it refuses the second config with ErrFormat", err)
	}

	noModel := zipOf(t, entry{"_rels/.rels", rootRelationships("/3D/3dmodel.model")},
		entry{"Metadata/Slic3r_PE_model.config", "<config/>"})

	err = threemf.GeometryOnly(t.Context(), &bytes.Buffer{}, bytes.NewReader(noModel), int64(len(noModel)),
		threemf.Limits{})
	if !errors.Is(err, threemf.ErrFormat) {
		t.Fatalf("GeometryOnly = %v for a file with no model, and it answers ErrFormat", err)
	}
}

func rootRelationships(target string) string {
	return `<?xml version="1.0" encoding="UTF-8"?>` +
		`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
		`<Relationship Target="` + target + `" Id="rel-1" ` +
		`Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`
}

// PrusaSlicer reads the model the relationships name, whatever its name.
// The copy keeps it and names it as the root.
func TestGeometryOnlyKeepsARootModelOfAnotherName(t *testing.T) {
	t.Parallel()

	data := zipOf(t,
		entry{"_rels/.rels", rootRelationships("/3D/plate.model")},
		entry{"3D/plate.model", minimalModel},
		entry{"3D/_rels/plate.model.rels", "<Relationships/>"},
		entry{"Metadata/Slic3r_PE.config", "; temperature = 205\n"},
	)

	var out bytes.Buffer
	if err := threemf.GeometryOnly(t.Context(), &out, bytes.NewReader(data), int64(len(data)),
		threemf.Limits{}); err != nil {
		t.Fatalf("GeometryOnly: %v", err)
	}

	want := []string{"3D/_rels/plate.model.rels", "3D/plate.model", "[Content_Types].xml", "_rels/.rels"}
	if names := entryNames(t, out.Bytes()); !slices.Equal(names, want) {
		t.Fatalf("the copy holds %v, and it holds %v", names, want)
	}

	if !bytes.Contains(readEntry(t, out.Bytes(), "_rels/.rels"), []byte(`Target="/3D/plate.model"`)) {
		t.Fatal("the copy's relationships do not name /3D/plate.model as the root")
	}
}

// PrusaSlicer reads each metadata entry by its type attribute, wherever it
// stands. The copy writes the model config again, so an entry hidden in an
// element a reader that follows the nesting skips stands where PrusaSlicer
// applies it, and ModelSettings reports it.
func TestGeometryOnlyWritesTheModelConfigWherePrusaSlicerReadsIt(t *testing.T) {
	t.Parallel()

	data := zipOf(t,
		entry{"_rels/.rels", rootRelationships("/3D/3dmodel.model")},
		entry{"3D/3dmodel.model", minimalModel},
		entry{"Metadata/Slic3r_PE_model.config", `<config><object id="1">` +
			`<metadata type="object" key="name" value="Cube"/>` +
			`<hidden><metadata type="object" key="start_gcode" value="M117 HIDDEN"/></hidden>` +
			`<volume firstid="0" lastid="11"><metadata type="volume" key="volume_type" value="ModelPart"/>` +
			`<metadata type="object" key="fill_density" value="500%"/></volume>` +
			`<metadata type="volume" key="perimeters" value="9"/>` +
			`<x:metadata xmlns:x="urn:x" type="object" key="start_gcode" value="M117 PREFIXED"/>` +
			`<metadata type="object" x:key="fill_pattern" x:value="gyroid" xmlns:x="urn:x"/>` +
			`</object></config>`},
	)

	var out bytes.Buffer
	if err := threemf.GeometryOnly(t.Context(), &out, bytes.NewReader(data), int64(len(data)),
		threemf.Limits{}); err != nil {
		t.Fatalf("GeometryOnly: %v", err)
	}

	objects, err := threemf.ModelSettings(t.Context(), bytes.NewReader(out.Bytes()), int64(out.Len()),
		threemf.Limits{})
	if err != nil {
		t.Fatal(err)
	}

	want := []threemf.ObjectSettings{{
		Entry: "Metadata/Slic3r_PE_model.config", ID: 1, Name: "Cube",
		Settings: []threemf.Setting{
			{Key: "start_gcode", Value: "M117 HIDDEN"}, {Key: "fill_density", Value: "500%"},
		},
		Parts: []threemf.PartSettings{{Type: threemf.PartModel, Settings: []threemf.Setting{
			{Key: "perimeters", Value: "9"},
		}}},
	}}
	if !reflect.DeepEqual(objects, want) {
		t.Fatalf("the copy's settings are\n%+v\nwant\n%+v", objects, want)
	}

	config := string(readEntry(t, out.Bytes(), "Metadata/Slic3r_PE_model.config"))
	if strings.Contains(config, "<hidden>") || strings.Contains(config, "PREFIXED") {
		t.Fatalf("the copy keeps the hidden element:\n%s", config)
	}

	if strings.Contains(config, `key=""`) {
		t.Fatalf("the copy keeps an empty metadata key:\n%s", config)
	}
}

func readEntry(t *testing.T, data []byte, name string) []byte {
	t.Helper()

	reader, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		t.Fatal(err)
	}

	for _, f := range reader.File {
		if f.Name != name {
			continue
		}

		body, openErr := f.Open()
		if openErr != nil {
			t.Fatal(openErr)
		}

		defer func() { _ = body.Close() }() // read-only

		out, readErr := io.ReadAll(body)
		if readErr != nil {
			t.Fatal(readErr)
		}

		return out
	}

	t.Fatalf("the archive has no %s", name)

	return nil
}

const minimalModel = `<?xml version="1.0" encoding="UTF-8"?>` +
	`<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">` +
	`<resources/><build/></model>`

// addEntries copies an archive and adds entries at its end.
func addEntries(t *testing.T, data []byte, extra ...entry) []byte {
	t.Helper()

	reader, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		t.Fatal(err)
	}

	var out bytes.Buffer

	w := zip.NewWriter(&out)

	for _, f := range reader.File {
		if err = w.Copy(f); err != nil {
			t.Fatal(err)
		}
	}

	for _, e := range extra {
		file, createErr := w.Create(e.name)
		if createErr != nil {
			t.Fatal(createErr)
		}

		if _, err = file.Write([]byte(e.data)); err != nil {
			t.Fatal(err)
		}
	}

	if err = w.Close(); err != nil {
		t.Fatal(err)
	}

	return out.Bytes()
}

func entryNames(t *testing.T, data []byte) []string {
	t.Helper()

	reader, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		t.Fatal(err)
	}

	names := make([]string, 0, len(reader.File))
	for _, f := range reader.File {
		names = append(names, f.Name)
	}

	slices.Sort(names)

	return names
}
