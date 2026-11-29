//go:build ignore

// generate writes table.go: the settings a PrusaSlicer object and a part of
// it may change, read from PrusaSlicer's own config definitions at one
// release tag. Run it with `go generate ./internal/options` from the module's
// folder. It needs the network to fetch the two source files from GitHub.
//
// The definitions are two files. PrintConfig.hpp lists the options of each
// config class: PrintObjectConfig holds what an object may change, and
// PrintRegionConfig what an object and each of its parts may change.
// PrintConfig.cpp defines each option: its bounds, and for a choice the
// spellings PrusaSlicer reads, in its s_keys_map_<Enum> tables.
package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"flag"
	"fmt"
	"go/format"
	"io"
	"log"
	"net/http"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

const sourceURL = "https://raw.githubusercontent.com/prusa3d/PrusaSlicer/version_%s/src/libslic3r/%s"

func main() {
	version := flag.String("version", "", "the PrusaSlicer release, such as 2.9.2")
	out := flag.String("out", "table.go", "the file to write")
	flag.Parse()

	if !regexp.MustCompile(`^\d+\.\d+\.\d+$`).MatchString(*version) {
		log.Fatal("give -version as a release number, such as 2.9.2")
	}

	hpp, hppSum, err := fetch(*version, "PrintConfig.hpp")
	if err != nil {
		log.Fatal(err)
	}

	cpp, cppSum, err := fetch(*version, "PrintConfig.cpp")
	if err != nil {
		log.Fatal(err)
	}

	options, err := parse(hpp, cpp)
	if err != nil {
		log.Fatal(err)
	}

	source, err := render(*version, hppSum, cppSum, options)
	if err != nil {
		log.Fatal(err)
	}

	if err = os.WriteFile(*out, source, 0o600); err != nil {
		log.Fatal(err)
	}
}

func fetch(version, name string) (string, string, error) {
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

	data, err := io.ReadAll(io.LimitReader(response.Body, limit))
	if err != nil {
		return "", "", fmt.Errorf("fetch %s: %w", name, err)
	}

	sum := sha256.Sum256(data)

	return string(data), hex.EncodeToString(sum[:]), nil
}

type option struct {
	key, kind, scope string
	min, max         string
	values           []string
}

var (
	member  = regexp.MustCompile(`\(\(ConfigOption(\w+)(?:<(\w+)>)?\s*,\s*(\w+)\)\)`)
	keysMap = regexp.MustCompile(`(?s)t_config_enum_values\s+s_keys_map_(\w+)\s*=?\s*\{(.*?)\};`)
	enumKey = regexp.MustCompile(`\{\s*"([^"]+)"\s*,`)
	added   = regexp.MustCompile(`def\s*=\s*this->add(?:_nullable)?\("(\w+)",\s*co(\w+)\)`)
	bound   = regexp.MustCompile(`def->(min|max)\s*=\s*(-?[0-9.]+)f?;`)
)

// regionShortcuts are settings no config class lists that PrusaSlicer still
// reads on an object and a part. normalize_fdm in PrintConfig.cpp turns
// extruder into the extruder of each feature of the region.
var regionShortcuts = [][]string{{"", "Int", "", "extruder"}}

// kinds maps a ConfigOption class to the kind the table names.
var kinds = map[string]string{
	"Bool": "KindBool", "Int": "KindInt", "Float": "KindFloat", "Percent": "KindPercent",
	"FloatOrPercent": "KindFloatOrPercent", "Enum": "KindEnum",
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

func parse(hpp, cpp string) ([]option, error) {
	enums := map[string][]string{}

	for _, found := range keysMap.FindAllStringSubmatch(cpp, -1) {
		for _, entry := range enumKey.FindAllStringSubmatch(found[2], -1) {
			enums[found[1]] = append(enums[found[1]], entry[1])
		}
	}

	defs := map[string]string{}
	positions := added.FindAllStringSubmatchIndex(cpp, -1)

	for at, position := range positions {
		end := len(cpp)
		if at+1 < len(positions) {
			end = positions[at+1][0]
		}

		key := cpp[position[2]:position[3]]
		if _, twice := defs[key]; !twice {
			defs[key] = cpp[position[0]:end]
		}
	}

	var (
		out  []option
		errs []error
	)

	seen := map[string]bool{}

	for _, class := range []struct{ name, scope string }{
		{"PrintObjectConfig", "ScopeObject"},
		{"PrintRegionConfig", "ScopeRegion"},
	} {
		members, err := classMembers(hpp, class.name)
		if err != nil {
			return nil, err
		}

		if len(members) == 0 {
			return nil, fmt.Errorf("the class %s lists no options", class.name)
		}

		if class.name == "PrintRegionConfig" {
			members = append(members, regionShortcuts...)
		}

		for _, found := range members {
			kind, enum, key := found[1], found[2], found[3]
			if seen[key] {
				continue
			}

			seen[key] = true

			named, known := kinds[kind]
			if !known {
				errs = append(errs, fmt.Errorf("%s is a ConfigOption%s, which the table does not read", key, kind))

				continue
			}

			def, defined := defs[key]
			if !defined {
				errs = append(errs, fmt.Errorf("PrintConfig.cpp does not define %s", key))

				continue
			}

			held := option{key: key, kind: named, scope: class.scope}

			for _, limit := range bound.FindAllStringSubmatch(def, -1) {
				if limit[1] == "min" {
					held.min = limit[2]
				} else {
					held.max = limit[2]
				}
			}

			if enum != "" {
				held.values = enums[enum]
				if len(held.values) == 0 {
					errs = append(errs, fmt.Errorf("%s takes %s, and PrintConfig.cpp has no s_keys_map_%s", key, enum, enum))
				}
			}

			out = append(out, held)
		}
	}

	slices.SortFunc(out, func(a, b option) int { return strings.Compare(a.key, b.key) })

	return out, errors.Join(errs...)
}

func render(version, hppSum, cppSum string, options []option) ([]byte, error) {
	var b bytes.Buffer

	fmt.Fprintf(&b, "// Code generated by generate.go from PrusaSlicer %s. DO NOT EDIT.\n\n", version)
	b.WriteString("package options\n\n")
	b.WriteString("// The release the table was read from, and the SHA-256 of the two source\n")
	b.WriteString("// files of that release tag.\n")
	b.WriteString("const (\n")
	fmt.Fprintf(&b, "\tSourceVersion = %q\n", version)
	fmt.Fprintf(&b, "\tsourceHPP = %q\n", hppSum)
	fmt.Fprintf(&b, "\tsourceCPP = %q\n", cppSum)
	b.WriteString(")\n\n")
	b.WriteString("//nolint:gochecknoglobals // the generated table; a const cannot hold a map.\n")
	b.WriteString("var table = map[string]Option{\n")

	for _, o := range options {
		fmt.Fprintf(&b, "\t%q: {Kind: %s, Scope: %s", o.key, o.kind, o.scope)

		for _, limit := range []struct{ name, value string }{{"Min", o.min}, {"Max", o.max}} {
			if limit.value == "" {
				continue
			}

			number, err := strconv.ParseFloat(limit.value, 64)
			if err != nil {
				return nil, fmt.Errorf("%s: %w", o.key, err)
			}

			fmt.Fprintf(&b, ", Has%s: true, %s: %s", limit.name, limit.name, strconv.FormatFloat(number, 'g', -1, 64))
		}

		if len(o.values) > 0 {
			b.WriteString(", Values: []string{")

			for i, value := range o.values {
				if i > 0 {
					b.WriteString(", ")
				}

				fmt.Fprintf(&b, "%q", value)
			}

			b.WriteString("}")
		}

		b.WriteString("},\n")
	}

	b.WriteString("}\n")

	return format.Source(b.Bytes())
}
