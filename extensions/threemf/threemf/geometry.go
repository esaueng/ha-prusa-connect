package threemf

import (
	"archive/zip"
	"context"
	"fmt"
	"io"
	"strings"
)

// The package parts GeometryOnly writes itself, the same for every file.
const (
	geometryContentTypes = `<?xml version="1.0" encoding="UTF-8"?>` + "\n" +
		`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
		`<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
		`<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>` +
		`<Default Extension="config" ContentType="text/xml"/></Types>` + "\n"
	geometryRelationships = `<?xml version="1.0" encoding="UTF-8"?>` + "\n" +
		`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
		`<Relationship Target="/3D/3dmodel.model" Id="rel-1" ` +
		`Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>` + "\n"
)

// GeometryOnly writes to w a copy of the 3MF file in r that holds the
// objects and nothing else a slicer reads as settings: every model file
// under 3D/, which PrusaSlicer reads whatever their names, and
// Slic3r_PE_model.config, which names the objects and their parts and holds
// their own settings. The project's print, filament and printer settings,
// its bed, its custom G-code, its layer ranges and its pictures are left out,
// so a slicer given settings from elsewhere reads none of them from the file.
//
// The content types and the package relationships are written new. A model
// config that two entries name, in any spelling PrusaSlicer reads, is
// refused, because the copy keeps one.
//
// It returns ErrFormat for a file it cannot read or with no
// 3D/3dmodel.model, and ErrLimit for one larger than the limits.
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

// geometryEntries reads the files GeometryOnly keeps: the model files and
// the model config, after the package parts it writes new.
func geometryEntries(ctx context.Context, a *archive) ([]keptEntry, error) {
	kept := &geometryFiles{seen: map[string]bool{}}

	for _, f := range a.zip.File {
		if err := kept.take(ctx, a, f); err != nil {
			return nil, err
		}
	}

	if !kept.hasMain {
		return nil, fmt.Errorf("%w: the file has no %s", ErrFormat, defaultModel)
	}

	entries := []keptEntry{
		{name: "[Content_Types].xml", data: []byte(geometryContentTypes)},
		{name: "_rels/.rels", data: []byte(geometryRelationships)},
	}
	entries = append(entries, kept.models...)

	if kept.config != nil {
		entries = append(entries, *kept.config)
	}

	return entries, nil
}

// geometryFiles collects the files GeometryOnly keeps, one entry at a time.
type geometryFiles struct {
	models  []keptEntry
	config  *keptEntry
	read    int64
	hasMain bool
	seen    map[string]bool
}

func (g *geometryFiles) take(ctx context.Context, a *archive, f *zip.File) error {
	name := normalizedEntryName(f.Name)
	folded := strings.ToLower(name)

	if settingsKind(f.Name) == ps2ModelConfig {
		if g.config != nil {
			return fmt.Errorf("%w: the project holds %s twice", ErrFormat, ps2ModelConfig)
		}

		data, err := readAll(ctx, f, a.limits.MaxMetadataBytes, "MaxMetadataBytes")
		if err != nil {
			return err
		}

		g.config = &keptEntry{name: ps2ModelConfig, data: data}

		return nil
	}

	if !strings.HasPrefix(folded, "3d/") || !strings.HasSuffix(folded, ".model") {
		return nil
	}

	// PrusaSlicer compares these names without regard to case, so two
	// spellings of one name are two readings of one file.
	if g.seen[folded] {
		return fmt.Errorf("%w: the project holds %s twice", ErrFormat, name)
	}

	g.seen[folded] = true

	data, err := readAll(ctx, f, a.limits.MaxModelBytes-g.read, "MaxModelBytes")
	if err != nil {
		return err
	}

	g.read += int64(len(data))

	if folded == strings.ToLower(defaultModel) {
		name, g.hasMain = defaultModel, true
	}

	g.models = append(g.models, keptEntry{name: name, data: data})

	return nil
}
