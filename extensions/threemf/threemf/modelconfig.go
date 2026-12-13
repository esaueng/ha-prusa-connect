package threemf

import (
	"bytes"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"strconv"
	"strings"
)

// configObject is one object of Slic3r_PE_model.config as PrusaSlicer 2
// reads it, with each metadata entry where PrusaSlicer applies it.
type configObject struct {
	id       int
	metadata []Setting
	volumes  []configVolume
}

type configVolume struct {
	first, last int
	metadata    []Setting
}

// parsePrusaModelConfig reads Slic3r_PE_model.config the way PrusaSlicer's
// 3mf.cpp does, whatever the nesting of its elements. An <object> starts the
// object that later entries belong to, and a <volume> the volume. A
// <metadata> goes to the object or to the volume by its type attribute; a
// volume entry with no volume of the current object to go to is dropped, as
// PrusaSlicer drops it. PrusaSlicer refuses a file with a duplicate object
// id, with metadata before any object, or with a metadata type of another
// name, and so does this.
func parsePrusaModelConfig(data []byte) ([]configObject, error) {
	state := configState{current: -1, volume: -1, seen: map[int]bool{}}
	dec := xml.NewDecoder(bytes.NewReader(data))

	for {
		// PrusaSlicer's expat reads names as written, with no namespaces, so
		// <x:metadata> is an element of another name. The raw tokens keep the
		// prefix, which the names below are held to.
		tok, err := dec.RawToken()
		if errors.Is(err, io.EOF) {
			return state.objects, nil
		}

		if err != nil {
			return nil, fmt.Errorf("XML: %w", err)
		}

		if start, ok := tok.(xml.StartElement); ok {
			if err = state.element(start); err != nil {
				return nil, err
			}
		}
	}
}

// configState is where PrusaSlicer's reader of the model config stands: the
// object and the volume that later entries belong to.
type configState struct {
	objects []configObject
	current int
	volume  int
	seen    map[int]bool
}

func (c *configState) element(start xml.StartElement) error {
	attr := func(name string) string {
		for _, a := range start.Attr {
			if a.Name.Space == "" && a.Name.Local == name {
				return a.Value
			}
		}

		return ""
	}

	if start.Name.Space != "" {
		return nil
	}

	switch start.Name.Local {
	case "object":
		id := atoi(attr("id"))
		if c.seen[id] {
			return fmt.Errorf("the object id %d is named twice", id)
		}

		c.seen[id] = true
		c.objects = append(c.objects, configObject{id: id})
		c.current = len(c.objects) - 1
	case "volume":
		if c.current < 0 {
			return errors.New("a volume comes before any object")
		}

		object := &c.objects[c.current]
		c.volume = len(object.volumes)
		object.volumes = append(object.volumes, configVolume{first: atoi(attr("firstid")), last: atoi(attr("lastid"))})
	case "metadata":
		return c.metadata(Setting{Key: attr("key"), Value: attr("value")}, attr("type"))
	}

	return nil
}

func (c *configState) metadata(entry Setting, kind string) error {
	if c.current < 0 {
		return errors.New("metadata comes before any object")
	}

	object := &c.objects[c.current]

	switch kind {
	case "object":
		if entry.Key != "" {
			object.metadata = append(object.metadata, entry)
		}
	case "volume":
		if entry.Key != "" && c.volume >= 0 && c.volume < len(object.volumes) {
			object.volumes[c.volume].metadata = append(object.volumes[c.volume].metadata, entry)
		}
	default:
		return fmt.Errorf("a metadata entry has the type %q", kind)
	}

	return nil
}

// atoi reads a number the way C's atoi does: the digits at the start, and 0
// for none.
func atoi(text string) int {
	text = strings.TrimSpace(text)
	end := 0

	for end < len(text) && (text[end] >= '0' && text[end] <= '9' || end == 0 && (text[0] == '-' || text[0] == '+')) {
		end++
	}

	n, err := strconv.Atoi(text[:end])
	if err != nil {
		return 0
	}

	return n
}

// writePrusaModelConfig writes objects as Slic3r_PE_model.config, each
// metadata entry inside the element it belongs to.
func writePrusaModelConfig(objects []configObject) []byte {
	var out bytes.Buffer

	out.WriteString(`<?xml version="1.0" encoding="UTF-8"?>` + "\n<config>\n")

	for _, object := range objects {
		fmt.Fprintf(&out, " <object id=\"%d\" instances_count=\"1\">\n", object.id)

		for _, entry := range object.metadata {
			writeConfigMetadata(&out, "  ", "object", entry)
		}

		for _, volume := range object.volumes {
			fmt.Fprintf(&out, "  <volume firstid=\"%d\" lastid=\"%d\">\n", volume.first, volume.last)

			for _, entry := range volume.metadata {
				writeConfigMetadata(&out, "   ", "volume", entry)
			}

			out.WriteString("  </volume>\n")
		}

		out.WriteString(" </object>\n")
	}

	out.WriteString("</config>\n")

	return out.Bytes()
}

func writeConfigMetadata(out *bytes.Buffer, indent, kind string, entry Setting) {
	fmt.Fprintf(out, "%s<metadata type=\"%s\" key=\"", indent, kind)
	_ = xml.EscapeText(out, []byte(entry.Key)) // a bytes.Buffer write never fails
	out.WriteString(`" value="`)
	_ = xml.EscapeText(out, []byte(entry.Value)) // a bytes.Buffer write never fails
	out.WriteString("\"/>\n")
}
