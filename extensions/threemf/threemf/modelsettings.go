package threemf

import (
	"bytes"
	"context"
	"encoding/xml"
	"fmt"
	"io"
	"slices"
)

// Setting is one key and value, as the file writes it.
type Setting struct {
	Key   string `json:"key"`
	Value string `json:"value"`
}

// ObjectSettings are the settings of one object of Slic3r_PE_model.config,
// and of each of its parts, in the order the file writes them.
type ObjectSettings struct {
	// Entry is the archive entry that holds them.
	Entry string `json:"entry"`
	// ID is the id of the object's resource in the model.
	ID   int    `json:"id"`
	Name string `json:"name,omitempty"`
	// Settings are the object's own settings, without its name.
	Settings []Setting      `json:"settings,omitempty"`
	Parts    []PartSettings `json:"parts,omitempty"`
}

// PartSettings are the settings of one part of an object.
type PartSettings struct {
	Name string   `json:"name,omitempty"`
	Type PartType `json:"type"`
	// Settings are the part's own settings, without the entries that
	// describe the part itself: its name, its type, its matrix and where it
	// came from.
	Settings []Setting `json:"settings,omitempty"`
}

// partFacts are the entries of a part that PrusaSlicer reads as facts about
// the part and never as a setting (3mf.cpp, _generate_volumes).
func partFacts() []string {
	return []string{
		"name", "modifier", "volume_type", "matrix", "source_file", "source_object_id", "source_volume_id",
		"source_offset_x", "source_offset_y", "source_offset_z", "source_in_inches", "source_in_meters",
		"source_is_builtin_volume",
	}
}

// ModelSettings reads the settings PrusaSlicer 2 applies to each object of a
// project and to each part of an object: every entry PrusaSlicer takes for
// Slic3r_PE_model.config, in any case or path spelling, each bounded by
// limits.MaxMetadataBytes. PrusaSlicer stops reading a project at a setting
// it does not know, so a caller checks them before the slicer runs.
//
// It returns ErrFormat for an entry it cannot read, and ErrLimit for one
// larger than the limits.
func ModelSettings(ctx context.Context, r io.ReaderAt, size int64, limits Limits) ([]ObjectSettings, error) {
	limits = limits.withDefaults()

	a, err := openArchive(r, size, limits)
	if err != nil {
		return nil, err
	}

	var out []ObjectSettings

	for _, f := range a.zip.File {
		if settingsKind(f.Name) != ps2ModelConfig {
			continue
		}

		data, readErr := readAll(ctx, f, a.limits.MaxMetadataBytes, "MaxMetadataBytes")
		if readErr != nil {
			return nil, readErr
		}

		objects, parseErr := modelSettingsOf(f.Name, data)
		if err = parseErr; err != nil {
			return nil, fmt.Errorf("%w: %s: %w", ErrFormat, f.Name, err)
		}

		out = append(out, objects...)
	}

	return out, nil
}

// ps2SettingsObject is one object of Slic3r_PE_model.config, as
// ModelSettings decodes it.
type ps2SettingsObject struct {
	ID       int       `xml:"id,attr"`
	Metadata []ps2Meta `xml:"metadata"`
	Volumes  []struct {
		Metadata []ps2Meta `xml:"metadata"`
	} `xml:"volume"`
}

func modelSettingsOf(entry string, data []byte) ([]ObjectSettings, error) {
	var doc struct {
		Objects []ps2SettingsObject `xml:"object"`
	}

	if err := xml.NewDecoder(bytes.NewReader(data)).Decode(&doc); err != nil {
		return nil, fmt.Errorf("XML: %w", err)
	}

	out := make([]ObjectSettings, 0, len(doc.Objects))
	for _, o := range doc.Objects {
		out = append(out, objectSettingsOf(entry, o))
	}

	return out, nil
}

func objectSettingsOf(entry string, o ps2SettingsObject) ObjectSettings {
	object := ObjectSettings{Entry: entry, ID: o.ID, Name: metaValue(o.Metadata, "name")}

	for _, m := range o.Metadata {
		if m.Key != "name" {
			object.Settings = append(object.Settings, Setting(m))
		}
	}

	facts := partFacts()

	for _, v := range o.Volumes {
		part := PartSettings{Name: metaValue(v.Metadata, "name"), Type: PartModel}
		if metaValue(v.Metadata, "modifier") == "1" {
			part.Type = PartModifier
		}

		if kind := metaValue(v.Metadata, "volume_type"); kind != "" {
			part.Type = PartType(kind)
		}

		for _, m := range v.Metadata {
			// PrusaSlicer compares a fact's key as it is written, so a key in
			// another case is read as a setting.
			if !slices.Contains(facts, m.Key) {
				part.Settings = append(part.Settings, Setting(m))
			}
		}

		object.Parts = append(object.Parts, part)
	}

	return object
}
