//go:build ignore

// generate writes the settings tables from PrusaSlicer's own sources at one
// release tag. Run it with `go generate ./internal/options` from the module's
// folder. It needs the network to fetch the source files from GitHub.
//
// It writes three things:
//
//   - table.go: every setting of an FFF print, filament and printer preset,
//     with its kind, bounds, choices and default, the tab it is on, and
//     whether a person may change it in a job. Settings an object or a part
//     may change carry their scope.
//   - ui/src/settings/catalog.ts: the settings a person may change, grouped
//     by the pages and groups of PrusaSlicer's Print and Filament tabs.
//   - the slicer.ps.* texts of ui/src/locales/en.json and cs.json: the label,
//     tooltip, unit and choice names of each of those settings, in
//     PrusaSlicer's own English and Czech.
//
// The sources are PrintConfig.hpp and PrintConfig.cpp (the definitions),
// Preset.cpp (which tab each setting belongs to), Tab.cpp (the pages and
// groups of the Print and Filament tabs) and PrusaSlicer_cs.po (the Czech
// translation).
package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"go/format"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

const sourceURL = "https://raw.githubusercontent.com/prusa3d/PrusaSlicer/version_%s/%s"

// The files read, by their path in the PrusaSlicer repository.
var sourceFiles = []string{
	"src/libslic3r/PrintConfig.hpp",
	"src/libslic3r/PrintConfig.cpp",
	"src/libslic3r/Preset.cpp",
	"src/slic3r/GUI/Tab.cpp",
	"resources/localization/cs/PrusaSlicer_cs.po",
}

func main() {
	version := flag.String("version", "", "the PrusaSlicer release, such as 2.9.2")
	out := flag.String("out", "table.go", "the Go table to write")
	ui := flag.String("ui", "../../ui/src", "the src folder of the module's page")
	from := flag.String("from", "", "a folder holding the source files already, by their base name")
	flag.Parse()

	if !regexp.MustCompile(`^\d+\.\d+\.\d+$`).MatchString(*version) {
		log.Fatal("give -version as a release number, such as 2.9.2")
	}

	sources := map[string]string{}
	sums := map[string]string{}

	for _, name := range sourceFiles {
		text, sum, err := fetch(*version, name, *from)
		if err != nil {
			log.Fatal(err)
		}

		sources[filepath.Base(name)] = text
		sums[filepath.Base(name)] = sum
	}

	defs, err := parse(sources)
	if err != nil {
		log.Fatal(err)
	}

	pages, err := layout(sources["Tab.cpp"], defs)
	if err != nil {
		log.Fatal(err)
	}

	czech := readPO(sources["PrusaSlicer_cs.po"])

	table, err := renderGo(*version, sums, defs, pages)
	if err != nil {
		log.Fatal(err)
	}

	if err = os.WriteFile(*out, table, 0o600); err != nil {
		log.Fatal(err)
	}

	texts := catalogTexts(defs, pages)

	if err = os.MkdirAll(filepath.Join(*ui, "settings"), 0o750); err != nil {
		log.Fatal(err)
	}

	if err = os.WriteFile(
		filepath.Join(*ui, "settings", "catalog.ts"),
		renderTS(*version, defs, pages, texts),
		0o600,
	); err != nil {
		log.Fatal(err)
	}

	for _, language := range []struct {
		file  string
		texts func(string) string
	}{
		{"en.json", func(english string) string { return english }},
		{"cs.json", func(english string) string {
			if translated, ok := czech[english]; ok {
				return translated
			}

			return english
		}},
	} {
		if err = mergeLocale(filepath.Join(*ui, "locales", language.file), texts, language.texts); err != nil {
			log.Fatal(err)
		}
	}
}

func fetch(version, name, from string) (string, string, error) {
	var data []byte

	if from != "" {
		read, err := os.ReadFile(filepath.Join(from, filepath.Base(name)))
		if err != nil {
			return "", "", fmt.Errorf("read %s: %w", name, err)
		}

		data = read
	} else {
		client := http.Client{Timeout: time.Minute}

		response, err := client.Get(fmt.Sprintf(sourceURL, version, name))
		if err != nil {
			return "", "", fmt.Errorf("fetch %s: %w", name, err)
		}

		defer func() { _ = response.Body.Close() }() // read-only

		if response.StatusCode != http.StatusOK {
			return "", "", fmt.Errorf("fetch %s: %s", name, response.Status)
		}

		const limit = 8 << 20

		data, err = io.ReadAll(io.LimitReader(response.Body, limit))
		if err != nil {
			return "", "", fmt.Errorf("fetch %s: %w", name, err)
		}
	}

	sum := sha256.Sum256(data)

	return string(data), hex.EncodeToString(sum[:]), nil
}

// def is one setting as PrintConfig.cpp defines it.
type def struct {
	key      string
	kind     string // Bool, Int, Float, Percent, FloatOrPercent, Enum, String, Point, ...
	vector   bool
	nullable bool
	scope    string // ScopeObject, ScopeRegion, or empty
	section  string // SectionPrint, SectionFilament, SectionPrinter, or empty
	mode     string // simple, advanced, expert
	min, max string
	values   []string
	choices  []string
	labels   []string
	// cloneFrom names the setting whose choices this one copies.
	cloneFrom string
	// perExtruder says the list holds one value for each extruder.
	perExtruder bool
	fallback    string
	hasValue    bool

	label, fullLabel, tooltip, sidetext string

	// problem is why the definition could not be read whole.
	problem error
}

var (
	member    = regexp.MustCompile(`\(\(ConfigOption(\w+)(?:<(\w+)>)?\s*,\s*(\w+)\)\)`)
	keysMap   = regexp.MustCompile(`(?s)t_config_enum_values\s+s_keys_map_(\w+)\s*=?\s*\{(.*?)\};`)
	enumEntry = regexp.MustCompile(`\{\s*"([^"]+)"\s*,\s*([^}]+?)\s*\}`)
	added     = regexp.MustCompile(`def\s*=\s*this->add(_nullable)?\("(\w+)",\s*co(\w+)\)`)
	bound     = regexp.MustCompile(`def->(min|max)\s*=\s*(-?)([0-9.]+f?|\w+);`)
	constant  = regexp.MustCompile(`const\s+(?:int|double|float)\s+(\w+)\s*=\s*(-?[0-9.]+)\s*;`)
	modeOf    = regexp.MustCompile(`def->mode\s*=\s*com(\w+)\s*;`)
	setEnum   = regexp.MustCompile(`(?s)def->set_enum<(\w+)>\(\s*\{(.*?)\}\s*\)\s*;`)
	defaulted = regexp.MustCompile(
		`(?s)def->set_default_value\(\s*new\s+ConfigOption(\w+?)(?:Nullable)?\s*(?:<(\w+)>)?\s*[({](.*?)[)}]\s*\)\s*;`,
	)
	stringLit = regexp.MustCompile(`(?:u8)?"((?:[^"\\]|\\.)*)"`)
	listItem  = regexp.MustCompile(`"(\w+)"`)
	// clonedEnum is a choice list copied from the def held in def_<key>.
	clonedEnum = regexp.MustCompile(`def->enum_def\s*=.*?def_(\w+)->enum_def->clone\(\)`)
)

// The settings no config class lists that PrusaSlicer still reads on an
// object and a part. normalize_fdm in PrintConfig.cpp turns extruder into
// the extruder of each feature of the region.
var regionShortcuts = [][]string{{"", "Int", "", "extruder"}}

// scalarKinds maps a ConfigOption class to its kind and whether it holds one
// value per extruder.
var scalarKinds = map[string]struct {
	kind   string
	vector bool
}{
	"Bool": {"Bool", false}, "Bools": {"Bool", true},
	"Int": {"Int", false}, "Ints": {"Int", true},
	"Float": {"Float", false}, "Floats": {"Float", true},
	"Percent": {"Percent", false}, "Percents": {"Percent", true},
	"FloatOrPercent": {"FloatOrPercent", false}, "FloatsOrPercents": {"FloatOrPercent", true},
	"Enum": {"Enum", false}, "Enums": {"Enum", true},
	"String": {"String", false}, "Strings": {"String", true},
	"Point": {"Point", false}, "Points": {"Point", true}, "Point3": {"Point", false},
}

// stripComments removes // and /* */ comments from C++ source, and leaves
// the text of string literals alone.
func stripComments(source string) string {
	var out strings.Builder

	for at := 0; at < len(source); at++ {
		c := source[at]

		switch {
		case c == '"':
			end := at + 1
			for end < len(source) && source[end] != '"' {
				if source[end] == '\\' {
					end++
				}

				end++
			}

			out.WriteString(source[at:min(end+1, len(source))])
			at = end
		case c == '\'' && at+2 < len(source):
			end := strings.IndexByte(source[at+1:], '\'')
			if end < 0 || end > 3 {
				out.WriteByte(c)

				continue
			}

			out.WriteString(source[at : at+end+2])
			at += end + 1
		case strings.HasPrefix(source[at:], "//"):
			end := strings.IndexByte(source[at:], '\n')
			if end < 0 {
				return out.String()
			}

			at += end - 1
		case strings.HasPrefix(source[at:], "/*"):
			end := strings.Index(source[at+2:], "*/")
			if end < 0 {
				return out.String()
			}

			at += end + 3
		default:
			out.WriteByte(c)
		}
	}

	return out.String()
}

// literal joins the C string literals of one expression, as the compiler
// joins adjacent literals.
func literal(expression string) (string, bool) {
	found := stringLit.FindAllStringSubmatch(expression, -1)
	if len(found) == 0 {
		return "", false
	}

	var out strings.Builder

	for _, piece := range found {
		unquoted, err := strconv.Unquote(`"` + piece[1] + `"`)
		if err != nil {
			unquoted = piece[1]
		}

		out.WriteString(unquoted)
	}

	return out.String(), true
}

// assigned reads the text a def block assigns to def->field, up to the
// semicolon that ends the statement.
func assigned(block, field string) (string, bool) {
	at := strings.Index(block, "def->"+field+" =")
	if at < 0 {
		at = strings.Index(block, "def->"+field+"=")
	}

	if at < 0 {
		return "", false
	}

	rest := block[at+len("def->"+field):]
	rest = strings.TrimLeft(rest, " =")

	inString := false

	for i := 0; i < len(rest); i++ {
		switch {
		case rest[i] == '\\' && inString:
			i++
		case rest[i] == '"':
			inString = !inString
		case rest[i] == ';' && !inString:
			if !strings.Contains(rest[:i], `"`) {
				return "", false
			}

			return literal(rest[:i])
		}
	}

	return "", false
}

func parse(sources map[string]string) (map[string]*def, error) {
	hpp := sources["PrintConfig.hpp"]
	cpp := stripComments(sources["PrintConfig.cpp"])
	preset := stripComments(sources["Preset.cpp"])

	enums := map[string][]string{}
	symbols := map[string]string{}

	for _, found := range keysMap.FindAllStringSubmatch(cpp, -1) {
		for _, entry := range enumEntry.FindAllStringSubmatch(found[2], -1) {
			enums[found[1]] = append(enums[found[1]], entry[1])
			symbol := strings.TrimSuffix(strings.TrimPrefix(entry[2], "int("), ")")
			symbol = symbol[strings.LastIndex(symbol, ":")+1:]
			symbols[found[1]+"::"+symbol] = entry[1]
		}
	}

	constants := map[string]string{}
	for _, found := range constant.FindAllStringSubmatch(cpp, -1) {
		constants[found[1]] = found[2]
	}

	defs := map[string]*def{}
	positions := added.FindAllStringSubmatchIndex(cpp, -1)

	var errs []error

	for at, position := range positions {
		end := len(cpp)
		if at+1 < len(positions) {
			end = positions[at+1][0]
		}

		key := cpp[position[4]:position[5]]
		if _, twice := defs[key]; twice {
			continue
		}

		class := cpp[position[6]:position[7]]

		kind, known := scalarKinds[class]
		if !known {
			kind.kind = class
		}

		held := &def{key: key, kind: kind.kind, vector: kind.vector, nullable: position[2] >= 0, mode: "simple"}
		block := cpp[position[0]:end]

		held.problem = held.read(block, enums, symbols, constants)

		defs[key] = held
	}

	for _, held := range defs {
		if source, ok := defs[held.cloneFrom]; ok {
			held.choices, held.labels = slices.Clone(source.choices), slices.Clone(source.labels)
		}
	}

	errs = append(errs, filamentOverrides(cpp, defs)...)

	if err := scopes(hpp, defs); err != nil {
		return nil, err
	}

	if err := sections(preset, cpp, defs); err != nil {
		return nil, err
	}

	// A setting of an SLA printer may be one the table cannot read. Only the
	// FFF settings have to be read whole.
	for _, key := range sortedKeys(defs) {
		if held := defs[key]; held.problem != nil && (held.section != "" || held.scope != "") {
			errs = append(errs, fmt.Errorf("%s: %w", key, held.problem))
		}
	}

	return defs, errors.Join(errs...)
}

func (d *def) read(block string, enums map[string][]string, symbols, constants map[string]string) error {
	d.label, _ = assigned(block, "label")
	d.fullLabel, _ = assigned(block, "full_label")
	d.tooltip, _ = assigned(block, "tooltip")
	d.sidetext, _ = assigned(block, "sidetext")

	if found := modeOf.FindStringSubmatch(block); found != nil {
		d.mode = strings.ToLower(found[1])
	}

	for _, limit := range bound.FindAllStringSubmatch(block, -1) {
		value := strings.TrimSuffix(limit[3], "f")
		if named, ok := constants[value]; ok {
			value = named
		} else if _, err := strconv.ParseFloat(value, 64); err != nil {
			return fmt.Errorf("the bound %s names %s, which the source does not define", limit[1], value)
		}

		number, err := strconv.ParseFloat(limit[2]+value, 64)
		if err != nil {
			return fmt.Errorf("the bound %s: %w", limit[1], err)
		}

		text := strconv.FormatFloat(number, 'g', -1, 64)
		if limit[1] == "min" {
			d.min = text
		} else {
			d.max = text
		}
	}

	// The choices are what PrusaSlicer's tab offers. The values are every
	// name PrusaSlicer reads from a config, which can be more.
	enum := enumName(block)

	if found := setEnum.FindStringSubmatch(block); found != nil {
		enum = found[1]
		pairs := enumEntry.FindAllStringSubmatch(found[2], -1)

		if len(pairs) > 0 {
			for _, pair := range pairs {
				d.choices = append(d.choices, pair[1])
				label, _ := literal(pair[2])
				d.labels = append(d.labels, label)
			}
		} else {
			for _, item := range listItem.FindAllStringSubmatch(found[2], -1) {
				d.choices = append(d.choices, item[1])
				d.labels = append(d.labels, item[1])
			}
		}
	}

	// A choice list copied from another setting, as bottom_fill_pattern
	// copies top_fill_pattern's, is filled in by parse once both are read.
	if found := clonedEnum.FindStringSubmatch(block); found != nil && len(d.choices) == 0 {
		d.cloneFrom = found[1]
	}

	if d.kind == "Enum" {
		d.values = enums[enum]
		if len(d.values) == 0 {
			return fmt.Errorf("an enum %q with no s_keys_map", enum)
		}

		if len(d.choices) == 0 && d.cloneFrom == "" {
			d.choices = slices.Clone(d.values)
			d.labels = slices.Clone(d.values)
		}
	}

	d.readDefault(block, symbols)

	return nil
}

// enumName is the enum a ConfigOptionEnum<T> or ConfigOptionEnums<T> of a
// def block names.
func enumName(block string) string {
	found := regexp.MustCompile(`ConfigOptionEnums?<(\w+)>`).FindStringSubmatch(block)
	if found == nil {
		return ""
	}

	return found[1]
}

// readDefault reads the value the definition starts with, in the form a
// config file writes it. A default it cannot read is left out.
func (d *def) readDefault(block string, symbols map[string]string) {
	found := defaulted.FindStringSubmatch(block)
	if found == nil {
		return
	}

	class, enum, body := found[1], found[2], strings.TrimSpace(found[3])

	switch strings.TrimSuffix(class, "s") {
	case "Bool":
		items := splitList(body)
		for i, item := range items {
			items[i] = map[string]string{"true": "1", "false": "0"}[item]
		}

		d.fallback, d.hasValue = strings.Join(items, ","), !slices.Contains(items, "")
	case "Int", "Float", "Percent":
		items := splitList(body)
		for i, item := range items {
			number, err := strconv.ParseFloat(strings.TrimSuffix(item, "f"), 64)
			if err != nil {
				return
			}

			items[i] = strconv.FormatFloat(number, 'f', -1, 64)
			if class == "Percent" || class == "Percents" {
				items[i] += "%"
			}
		}

		d.fallback, d.hasValue = strings.Join(items, ","), true
	case "FloatOrPercent":
		if class != "FloatOrPercent" {
			return
		}

		value, percent, _ := strings.Cut(body, ",")

		number, err := strconv.ParseFloat(strings.TrimSpace(value), 64)
		if err != nil {
			return
		}

		d.fallback = strconv.FormatFloat(number, 'f', -1, 64)
		if strings.TrimSpace(percent) == "true" {
			d.fallback += "%"
		}

		d.hasValue = true
	case "Enum":
		symbol := body[strings.LastIndex(body, ":")+1:]
		if value, ok := symbols[enum+"::"+symbol]; ok {
			d.fallback, d.hasValue = value, true
		}
	case "String":
		if class == "String" {
			text, ok := literal(body)
			d.fallback, d.hasValue = text, ok
		}
	}
}

func splitList(body string) []string {
	var items []string

	for item := range strings.SplitSeq(body, ",") {
		items = append(items, strings.TrimSpace(item))
	}

	return items
}

// filamentOverrides adds the filament_ settings PrintConfig.cpp declares in a
// loop, each a nullable copy of the printer's setting of the same name.
func filamentOverrides(cpp string, defs map[string]*def) []error {
	var errs []error

	loop := regexp.MustCompile(
		`(?s)for\s*\(const char \*opt_key\s*:\s*\{(.*?)\}\)\s*\{\s*auto it_opt = options\.find\(opt_key\);(.*?)\n    \}\n`,
	)

	for _, found := range loop.FindAllStringSubmatch(cpp, -1) {
		if !strings.Contains(found[2], `std::string("filament_")`) {
			continue
		}

		toVector := strings.Contains(found[2], "coFloatsOrPercents")

		for _, item := range listItem.FindAllStringSubmatch(found[1], -1) {
			base, ok := defs[item[1]]
			if !ok {
				errs = append(
					errs,
					fmt.Errorf("filament_%s copies %s, which PrintConfig.cpp does not define", item[1], item[1]),
				)

				continue
			}

			copied := *base
			copied.key = "filament_" + item[1]
			copied.nullable = true
			copied.scope, copied.section = "", ""

			if toVector {
				copied.vector = true
			}

			defs[copied.key] = &copied
		}
	}

	return errs
}

func classMembers(hpp, class string) ([][]string, error) {
	start := strings.Index(hpp, "PRINT_CONFIG_CLASS_DEFINE(\n    "+class+",")
	if start < 0 {
		return nil, fmt.Errorf("PrintConfig.hpp has no class %s", class)
	}

	end := strings.Index(hpp[start:], "\n)")
	if end < 0 {
		return nil, fmt.Errorf("the class %s has no end", class)
	}

	return member.FindAllStringSubmatch(hpp[start:start+end], -1), nil
}

// scopes marks the settings an object, and a part of one, may change.
func scopes(hpp string, defs map[string]*def) error {
	for _, class := range []struct{ name, scope string }{
		{"PrintObjectConfig", "ScopeObject"},
		{"PrintRegionConfig", "ScopeRegion"},
	} {
		members, err := classMembers(hpp, class.name)
		if err != nil {
			return err
		}

		if len(members) == 0 {
			return fmt.Errorf("the class %s lists no options", class.name)
		}

		if class.name == "PrintRegionConfig" {
			members = append(members, regionShortcuts...)
		}

		for _, found := range members {
			held, ok := defs[found[3]]
			if !ok {
				// PrintConfig.hpp still lists a setting PrusaSlicer stopped
				// defining, and reads it from a project without a word.
				kind, known := scalarKinds[found[1]]
				if !known {
					return fmt.Errorf("%s is a ConfigOption%s, which the table does not read", found[3], found[1])
				}

				held = &def{key: found[3], kind: kind.kind, vector: kind.vector, mode: "expert"}
				defs[found[3]] = held
			}

			if held.scope == "" {
				held.scope = class.scope
			}
		}
	}

	return nil
}

// sections marks the preset each setting is kept in, from the option lists
// of Preset.cpp and the extruder settings of PrintConfig.cpp.
func sections(preset, cpp string, defs map[string]*def) error {
	list := func(source, name string) ([]string, error) {
		found := regexp.MustCompile(`(?s)` + regexp.QuoteMeta(name) + `\s*=?\s*\{(.*?)\};`).FindStringSubmatch(source)
		if found == nil {
			return nil, fmt.Errorf("the source has no list %s", name)
		}

		var keys []string
		for _, item := range listItem.FindAllStringSubmatch(found[1], -1) {
			keys = append(keys, item[1])
		}

		return keys, nil
	}

	for _, group := range []struct {
		source, list, section string
	}{
		{preset, "s_Preset_print_options", "SectionPrint"},
		{preset, "s_Preset_filament_options", "SectionFilament"},
		{preset, "s_Preset_printer_options", "SectionPrinter"},
		{preset, "s_Preset_machine_limits_options", "SectionPrinter"},
		{cpp, "m_extruder_option_keys", "SectionPrinter"},
	} {
		keys, err := list(group.source, group.list)
		if err != nil {
			return err
		}

		for _, key := range keys {
			held, ok := defs[key]
			if !ok && group.section == "SectionPrinter" {
				// The machine limits are defined in a loop over the axes. A
				// printer setting is the operator's, so the table needs no
				// more of it than its name.
				held = &def{key: key, kind: "Float", vector: true, mode: "advanced"}
				defs[key] = held
			} else if !ok {
				return fmt.Errorf("%s names %s, which PrintConfig.cpp does not define", group.list, key)
			}

			if held.section == "" {
				held.section = group.section
			}

			// A filament list and an extruder setting of the printer hold
			// one value for each extruder.
			if group.list == "m_extruder_option_keys" || (held.section == "SectionFilament" && held.vector) {
				held.perExtruder = true
			}
		}
	}

	return nil
}

// page is one page of a tab, with its groups in the order the tab draws them.
type page struct {
	section string
	title   string
	groups  []group
}

type group struct {
	title string
	keys  []string
}

var (
	pageCall  = regexp.MustCompile(`add_options_page\(L\("([^"]+)"\)`)
	groupCall = regexp.MustCompile(`new_optgroup\(L\("([^"]+)"\)`)
	optionUse = regexp.MustCompile(
		`(?:append_single_option_line|get_option|create_line_with_widget\(optgroup\.get\(\),)\s*\(?\s*"(\w+)"`,
	)
)

// layout reads the pages and groups of the Print and Filament tabs.
func layout(tab string, defs map[string]*def) ([]page, error) {
	tab = stripComments(tab)

	var pages []page

	for _, build := range []struct{ function, section string }{
		{"void TabPrint::build()", "SectionPrint"},
		{"void TabFilament::build()", "SectionFilament"},
	} {
		start := strings.Index(tab, build.function)
		if start < 0 {
			return nil, fmt.Errorf("Tab.cpp has no %s", build.function)
		}

		end := strings.Index(tab[start:], "\n}\n")
		body := tab[start : start+end]

		var current *page

		for line := range strings.SplitSeq(body, "\n") {
			if found := pageCall.FindStringSubmatch(line); found != nil {
				pages = append(pages, page{section: build.section, title: found[1]})
				current = &pages[len(pages)-1]

				continue
			}

			if strings.Contains(line, "add_filament_overrides_page()") {
				overrides, err := filamentOverridesPage(tab)
				if err != nil {
					return nil, err
				}

				pages = append(pages, overrides)
				current = nil

				continue
			}

			if current == nil {
				continue
			}

			if found := groupCall.FindStringSubmatch(line); found != nil {
				current.groups = append(current.groups, group{title: found[1]})

				continue
			}

			for _, found := range optionUse.FindAllStringSubmatch(line, -1) {
				held, ok := defs[found[1]]
				if !ok || held.section != build.section || len(current.groups) == 0 {
					continue
				}

				last := &current.groups[len(current.groups)-1]
				if !slices.Contains(last.keys, found[1]) {
					last.keys = append(last.keys, found[1])
				}
			}
		}
	}

	return pages, nil
}

func filamentOverridesPage(tab string) (page, error) {
	start := strings.Index(tab, "filament_overrides_option_keys {")
	if start < 0 {
		return page{}, errors.New("Tab.cpp has no filament_overrides_option_keys")
	}

	end := strings.Index(tab[start:], "\n};")
	body := tab[start : start+end]

	overrides := page{section: "SectionFilament", title: "Filament Overrides"}
	heading := regexp.MustCompile(`\{"([^"]+)",\s*\{`)

	for _, block := range strings.Split(body, "}},") {
		found := heading.FindStringSubmatch(block)
		if found == nil {
			continue
		}

		held := group{title: found[1]}
		for _, item := range listItem.FindAllStringSubmatch(block[strings.Index(block, found[0])+len(found[0]):], -1) {
			held.keys = append(held.keys, item[1])
		}

		overrides.groups = append(overrides.groups, held)
	}

	if len(overrides.groups) == 0 {
		return page{}, errors.New("filament_overrides_option_keys holds no group")
	}

	return overrides, nil
}

// readPO reads the msgid and msgstr pairs of a gettext catalogue.
func readPO(po string) map[string]string {
	out := map[string]string{}

	var id, str *strings.Builder

	var hasContext bool

	flush := func() {
		if id != nil && str != nil && id.Len() > 0 && str.Len() > 0 && !hasContext {
			out[id.String()] = str.String()
		}

		id, str, hasContext = nil, nil, false
	}

	var into *strings.Builder

	for line := range strings.SplitSeq(po, "\n") {
		line = strings.TrimSpace(line)

		switch {
		case line == "":
			flush()

			into = nil
		case strings.HasPrefix(line, "msgctxt "):
			hasContext = true
			into = nil
		case strings.HasPrefix(line, "msgid "):
			id, str = &strings.Builder{}, nil
			into = id
			appendPO(into, strings.TrimPrefix(line, "msgid "))
		case strings.HasPrefix(line, "msgstr "):
			str = &strings.Builder{}
			into = str
			appendPO(into, strings.TrimPrefix(line, "msgstr "))
		case strings.HasPrefix(line, `"`) && into != nil:
			appendPO(into, line)
		case strings.HasPrefix(line, "msgid_plural") || strings.HasPrefix(line, "msgstr["):
			into = nil
			hasContext = true
		}
	}

	flush()

	return out
}

func appendPO(into *strings.Builder, quoted string) {
	text, err := strconv.Unquote(quoted)
	if err == nil {
		into.WriteString(text)
	}
}

// safe answers whether a person may set a setting in a job. A setting a
// person may set is a number, a switch or a choice of a print or filament
// preset. A text setting is never one: G-code, scripts, file names and notes
// are texts. The rest are settings the module controls itself.
func safe(d *def) bool {
	if d.section != "SectionPrint" && d.section != "SectionFilament" {
		return false
	}

	switch d.kind {
	case "Bool", "Int", "Float", "Percent", "FloatOrPercent":
	case "Enum":
		if d.vector {
			return false
		}
	default:
		return false
	}

	for _, word := range []string{"gcode", "post_process", "output_filename", "notes", "script", "compatible", "inherits"} {
		if strings.Contains(d.key, word) {
			return false
		}
	}

	return true
}

func renderGo(version string, sums map[string]string, defs map[string]*def, pages []page) ([]byte, error) {
	var b bytes.Buffer

	fmt.Fprintf(&b, "// Code generated by generate.go from PrusaSlicer %s. DO NOT EDIT.\n\n", version)
	b.WriteString("package options\n\n")
	b.WriteString("// The release the table was read from, and the SHA-256 of each source\n")
	b.WriteString("// file of that release tag.\n")
	b.WriteString("const (\n")
	fmt.Fprintf(&b, "\tSourceVersion = %q\n", version)

	for _, name := range sourceFiles {
		base := filepath.Base(name)
		fmt.Fprintf(&b, "\tsource%s = %q\n", strings.NewReplacer(".", "", "_", "").Replace(base), sums[base])
	}

	b.WriteString(")\n\n")
	b.WriteString("//nolint:gochecknoglobals // the generated table; a const cannot hold a map.\n")
	b.WriteString("var table = map[string]Option{\n")

	placed := placement(pages)

	for _, key := range sortedKeys(defs) {
		d := defs[key]
		if d.section == "" && d.scope == "" {
			continue
		}

		kind, known := map[string]string{
			"Bool": "KindBool", "Int": "KindInt", "Float": "KindFloat", "Percent": "KindPercent",
			"FloatOrPercent": "KindFloatOrPercent", "Enum": "KindEnum", "String": "KindString", "Point": "KindPoint",
		}[d.kind]
		if !known {
			return nil, fmt.Errorf("%s is a ConfigOption%s, which the table does not read", key, d.kind)
		}

		fmt.Fprintf(&b, "\t%q: {Kind: %s", key, kind)

		if d.vector {
			b.WriteString(", Vector: true")
		}

		if d.nullable {
			b.WriteString(", Nullable: true")
		}

		if d.perExtruder {
			b.WriteString(", PerExtruder: true")
		}

		if d.scope != "" {
			fmt.Fprintf(&b, ", Scope: %s", d.scope)
		}

		if d.section != "" {
			fmt.Fprintf(&b, ", Section: %s", d.section)
		}

		if safe(d) {
			b.WriteString(", Safe: true")
		}

		fmt.Fprintf(&b, ", Mode: Mode%s", strings.ToUpper(d.mode[:1])+d.mode[1:])

		if _, ok := placed[key]; ok {
			b.WriteString(", OnTab: true")
		}

		for _, limit := range []struct{ name, value string }{{"Min", d.min}, {"Max", d.max}} {
			if limit.value != "" {
				fmt.Fprintf(&b, ", Has%s: true, %s: %s", limit.name, limit.name, limit.value)
			}
		}

		if len(d.values) > 0 {
			b.WriteString(", Values: []string{")

			for i, value := range d.values {
				if i > 0 {
					b.WriteString(", ")
				}

				fmt.Fprintf(&b, "%q", value)
			}

			b.WriteString("}")
		}

		if d.hasValue && (d.kind != "String" || d.fallback != "") {
			fmt.Fprintf(&b, ", Default: %q, HasDefault: true", d.fallback)
		} else if d.hasValue {
			b.WriteString(", HasDefault: true")
		}

		b.WriteString("},\n")
	}

	b.WriteString("}\n")

	return format.Source(b.Bytes())
}

func sortedKeys[V any](m map[string]V) []string {
	keys := make([]string, 0, len(m))
	for key := range m {
		keys = append(keys, key)
	}

	slices.Sort(keys)

	return keys
}

// placement answers the page and group index of each setting a tab draws.
func placement(pages []page) map[string][2]int {
	placed := map[string][2]int{}

	for p, held := range pages {
		for g, inner := range held.groups {
			for _, key := range inner.keys {
				if _, twice := placed[key]; !twice {
					placed[key] = [2]int{p, g}
				}
			}
		}
	}

	return placed
}

// slug turns a title into one segment of a catalogue key.
func slug(title string) string {
	var out strings.Builder

	upper := false

	for _, r := range title {
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9':
			if upper {
				out.WriteRune(r - 'a' + 'A')
			} else {
				out.WriteRune(r)
			}

			upper = false
		case r >= 'A' && r <= 'Z':
			if out.Len() == 0 {
				out.WriteRune(r - 'A' + 'a')
			} else {
				out.WriteRune(r)
			}

			upper = false
		default:
			upper = out.Len() > 0
		}
	}

	return out.String()
}

// textKey names a text of the settings in the page's catalogue.
func textKey(parts ...string) string {
	return "slicer.ps." + strings.Join(parts, ".")
}

// catalogTexts is every English text the settings drawer shows, by key.
func catalogTexts(defs map[string]*def, pages []page) map[string]string {
	texts := map[string]string{}

	for _, held := range pages {
		section := sectionName(held.section)
		texts[textKey("page", section, slug(held.title))] = held.title

		for _, inner := range held.groups {
			texts[textKey("group", section, slug(held.title), slug(inner.title))] = inner.title
		}
	}

	for key, d := range defs {
		if !safe(d) {
			continue
		}

		label := d.label
		if label == "" {
			label = d.fullLabel
		}

		if label == "" {
			label = key
		}

		texts[textKey("setting", key, "label")] = label

		if d.fullLabel != "" && d.fullLabel != label {
			texts[textKey("setting", key, "full")] = d.fullLabel
		}

		if d.tooltip != "" {
			texts[textKey("setting", key, "tooltip")] = d.tooltip
		}

		// A unit is keyed by its setting: °C and ∆°C would share one slug.
		if d.sidetext != "" {
			texts[textKey("setting", key, "unit")] = d.sidetext
		}

		for i, value := range d.choices {
			label := d.labels[i]
			if label == "" {
				label = value
			}

			texts[textKey("setting", key, "choice", slug(value))] = label
		}
	}

	return texts
}

func sectionName(section string) string {
	return strings.ToLower(strings.TrimPrefix(section, "Section"))
}

func renderTS(version string, defs map[string]*def, pages []page, texts map[string]string) []byte {
	var b bytes.Buffer

	fmt.Fprintf(&b, "// Code generated by internal/options/generate.go from PrusaSlicer %s. DO NOT EDIT.\n", version)
	b.WriteString("//\n// The settings a person may change in a job, as PrusaSlicer's Print and\n")
	b.WriteString("// Filament tabs group them. Their texts are the slicer.ps.* keys of the\n")
	b.WriteString("// catalogue.\n\n")
	b.WriteString("import type { SettingDefinition, SettingPage } from './types';\n\n")
	fmt.Fprintf(&b, "export const SETTINGS_SOURCE = %q;\n\n", version)
	b.WriteString("export const SETTING_PAGES: readonly SettingPage[] = [\n")

	placed := map[string]bool{}

	for _, held := range pages {
		section := sectionName(held.section)

		var groups []string

		for _, inner := range held.groups {
			var keys []string

			for _, key := range inner.keys {
				if d := defs[key]; d != nil && safe(d) && !placed[key] {
					placed[key] = true
					keys = append(keys, fmt.Sprintf("%q", key))
				}
			}

			if len(keys) == 0 {
				continue
			}

			groups = append(groups, fmt.Sprintf("      { key: %q, settings: [%s] },",
				textKey("group", section, slug(held.title), slug(inner.title)), strings.Join(keys, ", ")))
		}

		if len(groups) == 0 {
			continue
		}

		fmt.Fprintf(&b, "  {\n    section: %q,\n    key: %q,\n    groups: [\n%s\n    ],\n  },\n",
			section, textKey("page", section, slug(held.title)), strings.Join(groups, "\n"))
	}

	b.WriteString("];\n\n")
	b.WriteString("export const SETTINGS: Readonly<Record<string, SettingDefinition>> = {\n")

	for _, key := range sortedKeys(defs) {
		d := defs[key]
		if !safe(d) {
			continue
		}

		fmt.Fprintf(&b, "  %s: {\n    section: %q,\n    kind: %q,\n    mode: %q,\n", key, sectionName(d.section),
			map[string]string{
				"Bool": "bool", "Int": "int", "Float": "float", "Percent": "percent",
				"FloatOrPercent": "floatOrPercent", "Enum": "enum",
			}[d.kind], d.mode)

		if d.vector {
			b.WriteString("    vector: true,\n")
		}

		if d.nullable {
			b.WriteString("    nullable: true,\n")
		}

		if d.min != "" {
			fmt.Fprintf(&b, "    min: %s,\n", d.min)
		}

		if d.max != "" {
			fmt.Fprintf(&b, "    max: %s,\n", d.max)
		}

		if d.sidetext != "" {
			fmt.Fprintf(&b, "    unit: %q,\n", textKey("setting", key, "unit"))
		}

		if _, ok := texts[textKey("setting", key, "tooltip")]; ok {
			b.WriteString("    tooltip: true,\n")
		}

		if _, ok := texts[textKey("setting", key, "full")]; ok {
			b.WriteString("    full: true,\n")
		}

		if len(d.choices) > 0 {
			b.WriteString("    choices: [")

			for i, value := range d.choices {
				if i > 0 {
					b.WriteString(", ")
				}

				fmt.Fprintf(&b, "%q", value)
			}

			b.WriteString("],\n")
		}

		if d.hasValue {
			fmt.Fprintf(&b, "    fallback: %q,\n", d.fallback)
		}

		if !placed[key] {
			b.WriteString("    unplaced: true,\n")
		}

		b.WriteString("  },\n")
	}

	b.WriteString("};\n")

	return b.Bytes()
}

// mergeLocale writes the slicer.ps.* texts into one catalogue file. The
// other keys keep their order, and the generated ones follow them, sorted.
func mergeLocale(path string, texts map[string]string, language func(string) string) error {
	data, err := os.ReadFile(path)
	if err != nil {
		return fmt.Errorf("read %s: %w", path, err)
	}

	decoder := json.NewDecoder(bytes.NewReader(data))

	if _, err = decoder.Token(); err != nil {
		return fmt.Errorf("read %s: %w", path, err)
	}

	type entry struct{ key, value string }

	var kept []entry

	for decoder.More() {
		token, err := decoder.Token()
		if err != nil {
			return fmt.Errorf("read %s: %w", path, err)
		}

		var value string
		if err = decoder.Decode(&value); err != nil {
			return fmt.Errorf("read %s: %w", path, err)
		}

		key, _ := token.(string)
		if !strings.HasPrefix(key, "slicer.ps.") {
			kept = append(kept, entry{key, value})
		}
	}

	for _, key := range sortedKeys(texts) {
		kept = append(kept, entry{key, language(texts[key])})
	}

	var out bytes.Buffer

	out.WriteString("{\n")

	for i, held := range kept {
		key, _ := json.Marshal(held.key)
		value, _ := marshalText(held.value)

		fmt.Fprintf(&out, "  %s: %s", key, value)

		if i < len(kept)-1 {
			out.WriteString(",")
		}

		out.WriteString("\n")
	}

	out.WriteString("}\n")

	return os.WriteFile(path, out.Bytes(), 0o600)
}

// marshalText writes a JSON string without escaping <, > and &, the way the
// catalogue files are written by hand.
func marshalText(text string) ([]byte, error) {
	var out bytes.Buffer

	encoder := json.NewEncoder(&out)
	encoder.SetEscapeHTML(false)

	if err := encoder.Encode(text); err != nil {
		return nil, err
	}

	return bytes.TrimRight(out.Bytes(), "\n"), nil
}
