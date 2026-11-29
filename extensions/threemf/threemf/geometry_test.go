package threemf_test

import (
	"archive/zip"
	"bytes"
	"errors"
	"os"
	"slices"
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
		entry{"3D/3dmodel.model", minimalModel},
		entry{"Metadata/Slic3r_PE_model.config", "<config/>"},
		entry{"metadata/SLIC3R_PE_MODEL.CONFIG", "<config/>"},
	)

	err := threemf.GeometryOnly(t.Context(), &bytes.Buffer{}, bytes.NewReader(data), int64(len(data)), threemf.Limits{})
	if !errors.Is(err, threemf.ErrFormat) {
		t.Fatalf("GeometryOnly = %v, and it refuses the second config with ErrFormat", err)
	}

	noModel := zipOf(t, entry{"Metadata/Slic3r_PE_model.config", "<config/>"})

	err = threemf.GeometryOnly(t.Context(), &bytes.Buffer{}, bytes.NewReader(noModel), int64(len(noModel)),
		threemf.Limits{})
	if !errors.Is(err, threemf.ErrFormat) {
		t.Fatalf("GeometryOnly = %v for a file with no model, and it answers ErrFormat", err)
	}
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
