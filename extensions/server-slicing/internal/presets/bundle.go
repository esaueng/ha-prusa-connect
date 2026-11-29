// Package presets reads the printer, print and filament presets a PrusaSlicer
// release ships, the vendor bundle, and answers which of them go together the
// way PrusaSlicer answers it.
//
// A vendor bundle is one INI file, such as resources/profiles/PrusaResearch.ini.
// Each preset is a section, [print:0.20mm SPEED @MK4S HF0.4], and a preset may
// inherit from others with `inherits = A; B`. A name that starts with * is a
// building block only and is never offered. A preset says which printers it
// fits with compatible_printers_condition, an expression PrusaSlicer
// evaluates against the printer preset. ADR-20261129-qy3 records how the
// module offers the presets.
package presets

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"maps"
	"slices"
	"strings"
)

// Kind is one of the three presets a job is sliced with.
type Kind string

// The kinds of FFF presets.
const (
	Printer  Kind = "printer"
	Print    Kind = "print"
	Filament Kind = "filament"
)

// ErrBundle reports a vendor bundle PrusaSlicer itself would refuse to load:
// a preset that inherits from a preset the bundle lacks, or a loop of
// inheritance.
var ErrBundle = errors.New("the vendor bundle cannot be read")

// Model is one printer model of the bundle, such as the MK4S.
type Model struct {
	ID       string
	Name     string
	Family   string
	Variants []string
}

// section is one preset as the file writes it, before inheritance.
type section struct {
	name    string
	values  map[string]string
	parents []string
}

// Bundle is one vendor bundle, read.
type Bundle struct {
	// Vendor is the vendor's name and Version the bundle's config_version.
	Vendor  string
	ID      string
	Version string
	Models  map[string]Model

	sections map[Kind]map[string]*section
	// order lists the presets of each kind that are offered, in the order
	// of the file.
	order map[Kind][]string
}

// The bounds of the file read. The PrusaResearch bundle of PrusaSlicer 2.9 is
// about 1.5 MB, and its longest line, a start G-code, a few kB.
const (
	maxBundleBytes   = 64 << 20
	initialLineBytes = 64 << 10
	maxLineBytes     = 4 << 20
)

// Parse reads a vendor bundle and checks its inheritance the way PrusaSlicer
// does when it loads one: every parent exists and no preset inherits from
// itself.
func Parse(r io.Reader, id string) (*Bundle, error) {
	bundle := &Bundle{
		ID:       id,
		Models:   map[string]Model{},
		sections: map[Kind]map[string]*section{Printer: {}, Print: {}, Filament: {}},
		order:    map[Kind][]string{},
	}

	scanner := bufio.NewScanner(io.LimitReader(r, maxBundleBytes))
	scanner.Buffer(make([]byte, 0, initialLineBytes), maxLineBytes)

	var (
		current  map[string]string
		vendor   = map[string]string{}
		modelOf  = map[string]map[string]string{}
		modelIDs []string
	)

	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" || line[0] == '#' || line[0] == ';' {
			continue
		}

		if line[0] == '[' && line[len(line)-1] == ']' {
			current = bundle.open(line[1:len(line)-1], vendor, modelOf, &modelIDs)

			continue
		}

		key, value, found := strings.Cut(line, "=")
		if !found || current == nil {
			continue
		}

		current[strings.TrimSpace(key)] = strings.TrimSpace(value)
	}

	if err := scanner.Err(); err != nil {
		return nil, fmt.Errorf("%w: %w", ErrBundle, err)
	}

	bundle.Vendor, bundle.Version = vendor["name"], vendor["config_version"]

	for _, model := range modelIDs {
		values := modelOf[model]
		variants, _ := splitList(values["variants"])
		bundle.Models[model] = Model{ID: model, Name: values["name"], Family: values["family"], Variants: variants}
	}

	if err := bundle.link(); err != nil {
		return nil, err
	}

	return bundle, nil
}

// open starts the section a header names and answers where its keys go.
func (b *Bundle) open(header string, vendor map[string]string, models map[string]map[string]string,
	order *[]string,
) map[string]string {
	group, name, _ := strings.Cut(header, ":")

	switch group {
	case "vendor":
		return vendor
	case "printer_model":
		values := map[string]string{}
		models[name] = values
		*order = append(*order, name)

		return values
	}

	kind := Kind(group)

	held, known := b.sections[kind]
	if !known || name == "" {
		return nil
	}

	if _, twice := held[name]; !twice && !strings.HasPrefix(name, "*") {
		b.order[kind] = append(b.order[kind], name)
	}

	values := map[string]string{}
	held[name] = &section{name: name, values: values}

	return values
}

// link reads the parents of each preset and refuses a parent that does not
// exist or a preset that inherits from itself.
func (b *Bundle) link() error {
	for kind, held := range b.sections {
		for _, preset := range held {
			parents, err := splitList(preset.values["inherits"])
			if err != nil {
				return fmt.Errorf("%w: the %s preset %q: inherits: %w", ErrBundle, kind, preset.name, err)
			}

			for _, parent := range parents {
				if _, found := held[parent]; !found {
					return fmt.Errorf("%w: the %s preset %q inherits from %q, which the bundle does not hold",
						ErrBundle, kind, preset.name, parent)
				}
			}

			preset.parents = parents
		}

		visiting := map[string]int{}
		for name := range held {
			if err := b.acyclic(kind, name, visiting); err != nil {
				return err
			}
		}
	}

	return nil
}

func (b *Bundle) acyclic(kind Kind, name string, state map[string]int) error {
	const (
		open = 1
		done = 2
	)

	switch state[name] {
	case done:
		return nil
	case open:
		return fmt.Errorf("%w: the %s preset %q inherits from itself", ErrBundle, kind, name)
	}

	state[name] = open

	for _, parent := range b.sections[kind][name].parents {
		if err := b.acyclic(kind, parent, state); err != nil {
			return err
		}
	}

	state[name] = done

	return nil
}

// Names lists the presets of a kind the bundle offers, in the order of the
// file. A building block whose name starts with * is never listed.
func (b *Bundle) Names(kind Kind) []string {
	return b.order[kind]
}

// Has says the bundle offers a preset of this kind and name.
func (b *Bundle) Has(kind Kind, name string) bool {
	held, found := b.sections[kind][name]

	return found && !strings.HasPrefix(held.name, "*")
}

// Value answers one setting of a preset after inheritance. PrusaSlicer
// applies the parents in the order inherits lists them and the preset's own
// settings last, so the preset's own value wins, then the last parent's.
func (b *Bundle) Value(kind Kind, name, key string) (string, bool) {
	held, found := b.sections[kind][name]
	if !found {
		return "", false
	}

	if key == "inherits" {
		return "", false
	}

	if value, own := held.values[key]; own {
		return value, true
	}

	for _, parent := range slices.Backward(held.parents) {
		if value, inherited := b.Value(kind, parent, key); inherited {
			return value, true
		}
	}

	return "", false
}

// Config answers every setting of a preset after inheritance.
func (b *Bundle) Config(kind Kind, name string) map[string]string {
	held, found := b.sections[kind][name]
	if !found {
		return nil
	}

	out := map[string]string{}

	for _, parent := range held.parents {
		maps.Copy(out, b.Config(kind, parent))
	}

	maps.Copy(out, held.values)

	delete(out, "inherits")

	return out
}

// splitList reads a list PrusaSlicer writes with semicolons between its
// items, each one bare or in double quotes with C escapes, the format of
// unescape_strings_cstyle.
func splitList(text string) ([]string, error) {
	text = strings.TrimSpace(text)
	if text == "" {
		return nil, nil
	}

	var out []string

	for at := 0; at <= len(text); at++ {
		item, next, err := listItem(text, skipSpaces(text, at))
		if err != nil {
			return nil, err
		}

		out = append(out, item)
		at = next
	}

	return out, nil
}

// listItem reads the item that starts at text[at] and answers the index of
// the semicolon after it, or the end of the text.
func listItem(text string, at int) (string, int, error) {
	if at >= len(text) || text[at] != '"' {
		end := strings.IndexByte(text[at:], ';')
		if end < 0 {
			end = len(text) - at
		}

		return strings.TrimSpace(text[at : at+end]), at + end, nil
	}

	item, next, err := quoted(text, at)
	if err != nil {
		return "", 0, err
	}

	next = skipSpaces(text, next)
	if next < len(text) && text[next] != ';' {
		return "", 0, fmt.Errorf("text after a quoted item at %d", next)
	}

	return item, next, nil
}

func skipSpaces(text string, at int) int {
	for at < len(text) && text[at] == ' ' {
		at++
	}

	return at
}

// quoted reads one item in double quotes from text[at], with C escapes, and
// answers the index after the closing quote.
func quoted(text string, at int) (string, int, error) {
	var out strings.Builder

	for i := at + 1; i < len(text); i++ {
		switch text[i] {
		case '"':
			return out.String(), i + 1, nil
		case '\\':
			i++
			if i >= len(text) {
				return "", 0, errors.New("an escape at the end of the text")
			}

			out.WriteByte(unescaped(text[i]))
		default:
			out.WriteByte(text[i])
		}
	}

	return "", 0, errors.New("a quote that is never closed")
}

func unescaped(c byte) byte {
	switch c {
	case 'n':
		return '\n'
	case 'r':
		return '\r'
	case 't':
		return '\t'
	default:
		return c
	}
}

// unescapeString reads one string setting the way unescape_string_cstyle
// does: a backslash and n is a new line, and a backslash and any other
// character is that character.
func unescapeString(text string) string {
	if !strings.Contains(text, `\`) {
		return text
	}

	var out strings.Builder

	for i := 0; i < len(text); i++ {
		if text[i] == '\\' && i+1 < len(text) {
			i++
			out.WriteByte(unescaped(text[i]))

			continue
		}

		out.WriteByte(text[i])
	}

	return out.String()
}
