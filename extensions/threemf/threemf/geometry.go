package threemf

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/xml"
	"fmt"
	"io"
	"strings"
)

// The content types GeometryOnly writes, the same for every file.
const geometryContentTypes = `<?xml version="1.0" encoding="UTF-8"?>` + "\n" +
	`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
	`<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
	`<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>` +
	`<Default Extension="config" ContentType="text/xml"/></Types>` + "\n"

// GeometryOnly writes to w a copy of the 3MF file in r that holds the
// objects and nothing else a slicer reads as settings. It keeps what
// PrusaSlicer 2 reads the objects from (3mf.cpp, _load_model_from_file):
//
//   - every entry whose name ends in .model, and the relationships of each
//   - the root model, which the last 3D-model relationship of _rels/.rels
//     names; the copy's _rels/.rels names it alone
//   - Slic3r_PE_model.config, read the way PrusaSlicer reads it and written
//     again, so each object's and each part's metadata stands where
//     PrusaSlicer applies it and a reader that follows the nesting finds the
//     same settings
//
// The project's print, filament and printer settings, its bed, its custom
// G-code, its layer ranges and its pictures are left out, so a slicer given
// settings from elsewhere reads none of them from the file. The support and
// seam painting on the triangles of the model parts stays, and is checked
// first. The painting of a modifier, a negative volume or a support volume
// is left out, as PrusaSlicer never slices with it.
//
// It returns ErrFormat for a file PrusaSlicer would not read, such as one
// with no _rels/.rels, no root model, or a model or model config named
// twice, a *PaintError for painting PrusaSlicer would misread, and ErrLimit
// for one larger than the limits.
func GeometryOnly(ctx context.Context, w io.Writer, r io.ReaderAt, size int64, limits Limits) error {
	limits = limits.withDefaults()

	a, err := openArchive(r, size, limits)
	if err != nil {
		return err
	}

	entries, err := geometryEntries(ctx, a)
	if err != nil {
		return err
	}

	out := zip.NewWriter(w)

	for _, entry := range entries {
		file, createErr := out.Create(entry.name)
		if createErr != nil {
			return fmt.Errorf("write %s: %w", entry.name, createErr)
		}

		if _, err = file.Write(entry.data); err != nil {
			return fmt.Errorf("write %s: %w", entry.name, err)
		}
	}

	if err = out.Close(); err != nil {
		return fmt.Errorf("write the archive: %w", err)
	}

	return nil
}

// keptEntry is one file of the copy GeometryOnly writes.
type keptEntry struct {
	name string
	data []byte
}

// geometryEntries reads the files GeometryOnly keeps and writes the package
// parts it makes new.
func geometryEntries(ctx context.Context, a *archive) ([]keptEntry, error) {
	root, err := rootModelTarget(ctx, a)
	if err != nil {
		return nil, err
	}

	kept := &geometryFiles{root: root, seen: map[string]bool{}}

	for _, f := range a.zip.File {
		if err = kept.take(ctx, a, f); err != nil {
			return nil, err
		}
	}

	if !kept.hasRoot {
		return nil, fmt.Errorf("%w: the root model %s is not in the file", ErrFormat, root)
	}

	if err = keepPartPaint(ctx, kept.models, root, kept.objects); err != nil {
		return nil, err
	}

	var rels bytes.Buffer

	rels.WriteString(`<?xml version="1.0" encoding="UTF-8"?>` + "\n" +
		`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
		`<Relationship Target="`)
	_ = xml.EscapeText(&rels, []byte(root)) // a bytes.Buffer write never fails
	rels.WriteString(`" Id="rel-1" Type="` + relModel + `"/></Relationships>` + "\n")

	entries := []keptEntry{
		{name: "[Content_Types].xml", data: []byte(geometryContentTypes)},
		{name: rootRels, data: rels.Bytes()},
	}
	entries = append(entries, kept.models...)

	if kept.config != nil {
		entries = append(entries, *kept.config)
	}

	return entries, nil
}

// rootModelTarget is the target of the last 3D-model relationship of
// _rels/.rels, as PrusaSlicer takes it: "/3D/3dmodel.model" in most files.
func rootModelTarget(ctx context.Context, a *archive) (string, error) {
	f := a.entryFold(rootRels)
	if f == nil {
		return "", fmt.Errorf("%w: the file has no %s", ErrFormat, rootRels)
	}

	data, err := readAll(ctx, f, a.limits.MaxMetadataBytes, "MaxMetadataBytes")
	if err != nil {
		return "", err
	}

	root := "/" + defaultModel

	err = scanTags(ctx, io.Discard, bytes.NewReader(data), func(t *tag) {
		if !t.closing && t.local() == "Relationship" && t.attrs.get("Type") == relModel {
			root = t.attrs.get("Target")
		}
	})
	if err != nil {
		return "", fmt.Errorf("%w: %s: %w", ErrFormat, rootRels, err)
	}

	return root, nil
}

// geometryFiles collects the files GeometryOnly keeps, one entry at a time.
type geometryFiles struct {
	root    string
	models  []keptEntry
	config  *keptEntry
	objects []configObject
	read    int64
	hasRoot bool
	seen    map[string]bool
}

func (g *geometryFiles) take(ctx context.Context, a *archive, f *zip.File) error {
	// PrusaSlicer turns backslashes into slashes before it compares a name.
	name := strings.ReplaceAll(f.Name, "\\", "/")
	folded := strings.ToLower(name)

	switch {
	case settingsKind(f.Name) == ps2ModelConfig:
		return g.takeConfig(ctx, a, f)
	case strings.HasSuffix(folded, ".model"), strings.HasSuffix(folded, ".model.rels") &&
		strings.Contains(folded, "_rels/"):
	default:
		return nil
	}

	if g.seen[name] {
		return fmt.Errorf("%w: the project holds %s twice", ErrFormat, name)
	}

	g.seen[name] = true

	data, err := readAll(ctx, f, a.limits.MaxModelBytes-g.read, "MaxModelBytes")
	if err != nil {
		return err
	}

	g.read += int64(len(data))
	g.hasRoot = g.hasRoot || "/"+name == g.root
	g.models = append(g.models, keptEntry{name: name, data: data})

	return nil
}

// takeConfig reads Slic3r_PE_model.config as PrusaSlicer does and keeps it
// written again.
func (g *geometryFiles) takeConfig(ctx context.Context, a *archive, f *zip.File) error {
	if g.config != nil {
		return fmt.Errorf("%w: the project holds %s twice", ErrFormat, ps2ModelConfig)
	}

	data, err := readAll(ctx, f, a.limits.MaxMetadataBytes, "MaxMetadataBytes")
	if err != nil {
		return err
	}

	objects, err := parsePrusaModelConfig(data)
	if err != nil {
		return fmt.Errorf("%w: %s: %w", ErrFormat, f.Name, err)
	}

	g.config = &keptEntry{name: ps2ModelConfig, data: writePrusaModelConfig(objects)}
	g.objects = objects

	return nil
}
