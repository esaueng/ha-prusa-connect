package presets

import (
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"slices"
	"strconv"
	"strings"
	"sync"

	"github.com/prusa3d/server-slicing/internal/options"
	"github.com/prusa3d/server-slicing/internal/settings"
	"github.com/prusa3d/server-slicing/internal/thumbnails"
)

// Source says where a preset comes from.
type Source string

// The sources of a preset.
const (
	// SourceVendor is a preset of the vendor bundle of the installed slicer.
	SourceVendor Source = "vendor"
	// SourceProfile is one part of a saved profile, which the operator
	// wrote in the module's stl_profiles setting.
	SourceProfile Source = "profile"
)

// The prefixes of a preset's id, which say its source.
const (
	vendorPrefix  = "vendor:"
	profilePrefix = "profile:"
)

// VendorPrefix starts the id of a preset of the vendor bundle.
const VendorPrefix = vendorPrefix

// ErrPreset is a selection or a setting the catalog does not take. The
// message says which and why.
var ErrPreset = errors.New("the presets do not fit")

// Preset is one preset, as the routes list it.
type Preset struct {
	// ID names the preset in a job: vendor: or profile: and its name.
	ID     string `json:"id"`
	Name   string `json:"name"`
	Source Source `json:"source"`
	// Alias is the shorter name PrusaSlicer shows for a vendor filament.
	Alias string `json:"alias,omitempty"`
}

// PrinterPreset is a printer preset and what the page needs to know of it.
type PrinterPreset struct {
	Preset

	// Model is the printer model, such as MK4S, and Variant the nozzle
	// variant of that model, such as HF0.4.
	Model     string  `json:"model,omitempty"`
	Variant   string  `json:"variant,omitempty"`
	NozzleMM  float64 `json:"nozzle_mm,omitempty"`
	HighFlow  bool    `json:"high_flow,omitempty"`
	Extruders int     `json:"extruders"`
	// NozzlesMM and HighFlows hold the nozzle of each extruder, in order.
	NozzlesMM []float64        `json:"nozzles_mm"`
	HighFlows []bool           `json:"high_flows"`
	Bed       *settings.STLBed `json:"bed,omitempty"`
	// Thumbnails are the pictures the printer shows of a file, which the
	// page draws and stores in the project it slices.
	Thumbnails []thumbnails.Size `json:"thumbnails"`
}

// PrintPreset is a print preset, the quality.
type PrintPreset struct {
	Preset

	LayerHeightMM float64 `json:"layer_height_mm,omitempty"`
}

// FilamentPreset is a filament preset.
type FilamentPreset struct {
	Preset

	Type   string `json:"type,omitempty"`
	Vendor string `json:"vendor,omitempty"`
	// NotWith lists the print presets of the printer this filament does
	// not fit, by id. It is empty for a filament that fits every one.
	NotWith []string `json:"not_with,omitempty"`
}

// Compatible is what goes with one printer preset.
type Compatible struct {
	Printer   string           `json:"printer"`
	Prints    []PrintPreset    `json:"prints"`
	Filaments []FilamentPreset `json:"filaments"`
	// DefaultPrint and DefaultFilament are the presets the printer preset
	// names as its own, when they fit.
	DefaultPrint    string `json:"default_print,omitempty"`
	DefaultFilament string `json:"default_filament,omitempty"`
}

// Selection is the three presets a job is sliced with, by id.
type Selection struct {
	Printer  string `json:"printer"`
	Print    string `json:"print"`
	Filament string `json:"filament"`
}

// Values are the settings a person may change, as the chosen print and
// filament presets set them.
type Values struct {
	Print    map[string]string `json:"print"`
	Filament map[string]string `json:"filament"`
}

// profile is one saved profile, split into the parts of its three presets.
type profile struct {
	parts map[Kind]map[string]string
}

// Catalog is every preset one slicer offers: the vendor bundle it ships, and
// the saved profiles of the operator.
type Catalog struct {
	bundle   *Bundle
	profiles map[string]profile
	printers []PrinterPreset

	// Log receives each condition that cannot be evaluated, once. Nil
	// discards them.
	Log *slog.Logger

	mu         sync.Mutex
	compatible map[string]Compatible
	// unreadable is the conditions logged already.
	unreadable map[string]bool
}

// NewCatalog builds the catalog of a bundle, which may be nil, and of the
// saved profiles, each the checked text of a PrusaSlicer config export.
func NewCatalog(bundle *Bundle, saved map[string]string) *Catalog {
	c := &Catalog{bundle: bundle, profiles: map[string]profile{}, compatible: map[string]Compatible{}}

	for _, name := range slices.Sorted(maps.Keys(saved)) {
		c.profiles[name] = split(saved[name])
		c.printers = append(c.printers, c.printerPreset(profilePrefix+name))
	}

	if bundle != nil {
		for _, name := range bundle.Names(Printer) {
			if c.offered(name) {
				c.printers = append(c.printers, c.printerPreset(vendorPrefix+name))
			}
		}
	}

	return c
}

// split puts each line of a saved profile into the part of the preset that
// keeps the setting. A setting no preset keeps goes with the print, so the
// three parts together are the whole profile again.
func split(config string) profile {
	held := profile{parts: map[Kind]map[string]string{Printer: {}, Print: {}, Filament: {}}}

	for line := range strings.SplitSeq(config, "\n") {
		key, value, found := strings.Cut(line, " = ")
		if !found {
			continue
		}

		switch options.SectionOf(key) {
		case options.SectionPrinter:
			held.parts[Printer][key] = value
		case options.SectionFilament:
			held.parts[Filament][key] = value
		case options.SectionPrint:
			held.parts[Print][key] = value
		default:
			held.parts[Print][key] = value
		}
	}

	return held
}

// offered says the bundle offers a printer preset to slice with: an FFF
// printer of a model and variant the bundle describes.
func (c *Catalog) offered(name string) bool {
	if technology, _ := c.bundle.Value(Printer, name, "printer_technology"); technology != "" && technology != "FFF" {
		return false
	}

	model, _ := c.bundle.Value(Printer, name, "printer_model")
	variant, _ := c.bundle.Value(Printer, name, "printer_variant")

	held, found := c.bundle.Models[model]

	return found && slices.Contains(held.Variants, variant)
}

// Bundle is the vendor bundle of the catalog, or nil.
func (c *Catalog) Bundle() *Bundle { return c.bundle }

// Printers lists the printer presets: the saved profiles first, then the
// vendor's in the order of its bundle.
func (c *Catalog) Printers() []PrinterPreset { return c.printers }

// value reads one setting of a preset, with PrusaSlicer's default where the
// preset sets none.
func (c *Catalog) value(kind Kind, id, key string) (string, bool) {
	if text, found := c.own(kind, id, key); found {
		return text, true
	}

	if option, known := options.Setting(key); known && option.HasDefault {
		return option.Default, true
	}

	return "", false
}

// own reads one setting the preset sets itself or inherits.
func (c *Catalog) own(kind Kind, id, key string) (string, bool) {
	switch {
	case strings.HasPrefix(id, vendorPrefix) && c.bundle != nil:
		return c.bundle.Value(kind, strings.TrimPrefix(id, vendorPrefix), key)
	case strings.HasPrefix(id, profilePrefix):
		held, found := c.profiles[strings.TrimPrefix(id, profilePrefix)]
		if !found {
			return "", false
		}

		text, set := held.parts[kind][key]

		return text, set
	}

	return "", false
}

// has says the catalog holds a preset of this kind and id.
func (c *Catalog) has(kind Kind, id string) bool {
	switch {
	case strings.HasPrefix(id, vendorPrefix) && c.bundle != nil:
		name := strings.TrimPrefix(id, vendorPrefix)
		if kind == Printer {
			return c.bundle.Has(kind, name) && c.offered(name)
		}

		return c.bundle.Has(kind, name)
	case strings.HasPrefix(id, profilePrefix):
		_, found := c.profiles[strings.TrimPrefix(id, profilePrefix)]

		return found
	}

	return false
}

// config answers every setting a preset sets, after inheritance.
func (c *Catalog) config(kind Kind, id string) map[string]string {
	switch {
	case strings.HasPrefix(id, vendorPrefix) && c.bundle != nil:
		return c.bundle.Config(kind, strings.TrimPrefix(id, vendorPrefix))
	case strings.HasPrefix(id, profilePrefix):
		return maps.Clone(c.profiles[strings.TrimPrefix(id, profilePrefix)].parts[kind])
	}

	return nil
}

func (c *Catalog) printerPreset(id string) PrinterPreset {
	name := strings.TrimPrefix(strings.TrimPrefix(id, vendorPrefix), profilePrefix)
	source := SourceVendor

	if strings.HasPrefix(id, profilePrefix) {
		source = SourceProfile
	}

	out := PrinterPreset{Preset: Preset{ID: id, Name: name, Source: source}}
	out.Model, _ = c.own(Printer, id, "printer_model")
	out.Variant, _ = c.own(Printer, id, "printer_variant")

	nozzles, _ := c.value(Printer, id, "nozzle_diameter")
	items := strings.Split(nozzles, ",")
	flows, _ := c.value(Printer, id, "nozzle_high_flow")
	flowItems := strings.Split(flows, ",")
	out.Extruders = len(items)

	// A list shorter than the extruders gives its first value to the rest,
	// as get_at does in PrusaSlicer.
	for at, item := range items {
		nozzle, _ := strconv.ParseFloat(strings.TrimSpace(item), 64)
		flow := flowItems[0]

		if at < len(flowItems) {
			flow = flowItems[at]
		}

		out.NozzlesMM = append(out.NozzlesMM, nozzle)
		out.HighFlows = append(out.HighFlows, strings.TrimSpace(flow) == "1")
	}

	out.NozzleMM, out.HighFlow = out.NozzlesMM[0], out.HighFlows[0]

	shape, _ := c.value(Printer, id, "bed_shape")
	height, _ := c.value(Printer, id, "max_print_height")

	if bed, ok := settings.Bed(shape, height); ok {
		out.Bed = &bed
	}

	pictures, _ := c.value(Printer, id, "thumbnails")
	format, _ := c.value(Printer, id, "thumbnails_format")

	out.Thumbnails = thumbnails.Parse(pictures, format)
	if out.Thumbnails == nil {
		out.Thumbnails = []thumbnails.Size{}
	}

	return out
}

// printerVariables answers the variables a condition of a print or filament
// preset reads: the printer preset's settings, and printer_preset and
// num_extruders, as update_compatible_internal of Preset.cpp sets them.
func (c *Catalog) printerVariables(id string) Variables {
	name := strings.TrimPrefix(strings.TrimPrefix(id, vendorPrefix), profilePrefix)

	return func(key string) (string, bool) {
		switch key {
		case "printer_preset":
			return name, true
		case "num_extruders":
			nozzles, _ := c.value(Printer, id, "nozzle_diameter")

			return strconv.Itoa(len(strings.Split(nozzles, ","))), true
		}

		return c.value(Printer, id, key)
	}
}

// vendorOf is the vendor a preset belongs to: the bundle's for a vendor
// preset, none for a saved print or filament, and the bundle's for a saved
// printer of a model the bundle describes.
func (c *Catalog) vendorOf(kind Kind, id string) string {
	if c.bundle == nil {
		return ""
	}

	if strings.HasPrefix(id, vendorPrefix) {
		return c.bundle.ID
	}

	if kind == Printer {
		if model, _ := c.own(Printer, id, "printer_model"); model != "" {
			if _, found := c.bundle.Models[model]; found {
				return c.bundle.ID
			}
		}
	}

	return ""
}

// readable says a condition was evaluated. One that cannot be is no fit, so a
// preset whose condition the module misreads is never offered: PrusaSlicer
// itself offers it, and the module may not know why (ADR-20261129-qy3
// rule 5). Each one is logged once.
func (c *Catalog) readable(id, condition string, err error) bool {
	if err == nil {
		return true
	}

	c.mu.Lock()
	logged := c.unreadable[id+"\n"+condition]

	if c.unreadable == nil {
		c.unreadable = map[string]bool{}
	}

	c.unreadable[id+"\n"+condition] = true
	c.mu.Unlock()

	if !logged && c.Log != nil {
		c.Log.Warn("a preset's condition cannot be evaluated, so the preset is not offered",
			"preset", id, "condition", condition, "error", err)
	}

	return false
}

// fitsPrinter is is_compatible_with_printer of Preset.cpp.
func (c *Catalog) fitsPrinter(kind Kind, id, printer string, vars Variables) bool {
	// A part of a saved profile always fits the printer of the same profile.
	if strings.HasPrefix(id, profilePrefix) && id == printer {
		return true
	}

	if vendor := c.vendorOf(kind, id); vendor != "" && vendor != c.vendorOf(Printer, printer) {
		return false
	}

	condition, _ := c.own(kind, id, "compatible_printers_condition")
	listed, _ := c.own(kind, id, "compatible_printers")
	names, err := splitList(listed)

	if err != nil {
		names = nil
	}

	if len(names) == 0 && strings.TrimSpace(condition) != "" {
		fits, evalErr := evaluate(unquoteCondition(condition), vars)

		return c.readable(id, condition, evalErr) && fits
	}

	printerName := strings.TrimPrefix(strings.TrimPrefix(printer, vendorPrefix), profilePrefix)

	return len(names) == 0 || slices.Contains(names, printerName)
}

// fitsPrint is is_compatible_with_print of Preset.cpp.
func (c *Catalog) fitsPrint(id, quality, printer string) bool {
	if strings.HasPrefix(id, profilePrefix) && id == quality {
		return true
	}

	if vendor := c.vendorOf(Filament, id); vendor != "" && vendor != c.vendorOf(Printer, printer) {
		return false
	}

	condition, _ := c.own(Filament, id, "compatible_prints_condition")
	listed, _ := c.own(Filament, id, "compatible_prints")
	names, err := splitList(listed)

	if err != nil {
		names = nil
	}

	if len(names) == 0 && strings.TrimSpace(condition) != "" {
		fits, evalErr := evaluate(unquoteCondition(condition), func(key string) (string, bool) {
			return c.value(Print, quality, key)
		})

		return c.readable(id, condition, evalErr) && fits
	}

	printName := strings.TrimPrefix(strings.TrimPrefix(quality, vendorPrefix), profilePrefix)

	return len(names) == 0 || slices.Contains(names, printName)
}

// unquoteCondition reads a condition PrusaSlicer wrote in double quotes, as
// a config export does.
func unquoteCondition(condition string) string {
	condition = strings.TrimSpace(condition)
	if len(condition) >= 2 && condition[0] == '"' && condition[len(condition)-1] == '"' {
		if text, _, err := quoted(condition, 0); err == nil {
			return text
		}
	}

	return condition
}

// Compatible answers the print and filament presets that go with a printer
// preset, the way PrusaSlicer lists them for that printer.
func (c *Catalog) Compatible(printer string) (Compatible, error) {
	c.mu.Lock()
	held, found := c.compatible[printer]
	c.mu.Unlock()

	if found {
		return held, nil
	}

	if !c.has(Printer, printer) {
		return Compatible{}, fmt.Errorf("%w: there is no printer preset %q", ErrPreset, printer)
	}

	vars := c.printerVariables(printer)
	out := Compatible{Printer: printer, Prints: []PrintPreset{}, Filaments: []FilamentPreset{}}

	for _, id := range c.ids(Print) {
		if c.fitsPrinter(Print, id, printer, vars) {
			out.Prints = append(out.Prints, c.printPreset(id))
		}
	}

	for _, id := range c.ids(Filament) {
		if !c.fitsPrinter(Filament, id, printer, vars) {
			continue
		}

		filament := c.filamentPreset(id)
		fitsOne := false

		for _, quality := range out.Prints {
			if c.fitsPrint(id, quality.ID, printer) {
				fitsOne = true
			} else {
				filament.NotWith = append(filament.NotWith, quality.ID)
			}
		}

		if fitsOne || len(out.Prints) == 0 {
			out.Filaments = append(out.Filaments, filament)
		}
	}

	out.DefaultPrint, out.DefaultFilament = c.defaults(printer, out)

	c.mu.Lock()
	c.compatible[printer] = out
	c.mu.Unlock()

	return out, nil
}

// ids lists every preset of a kind: the saved profiles, then the vendor's.
func (c *Catalog) ids(kind Kind) []string {
	ids := make([]string, 0, len(c.profiles))

	for _, name := range slices.Sorted(maps.Keys(c.profiles)) {
		ids = append(ids, profilePrefix+name)
	}

	if c.bundle != nil {
		for _, name := range c.bundle.Names(kind) {
			ids = append(ids, vendorPrefix+name)
		}
	}

	return ids
}

func (c *Catalog) printPreset(id string) PrintPreset {
	out := PrintPreset{Preset: c.preset(Print, id)}

	if text, found := c.value(Print, id, "layer_height"); found {
		out.LayerHeightMM, _ = strconv.ParseFloat(text, 64)
	}

	return out
}

func (c *Catalog) filamentPreset(id string) FilamentPreset {
	out := FilamentPreset{Preset: c.preset(Filament, id)}

	if text, found := c.own(Filament, id, "filament_type"); found {
		if items, err := splitList(text); err == nil && len(items) > 0 {
			out.Type = items[0]
		}
	}

	out.Vendor, _ = c.own(Filament, id, "filament_vendor")
	out.Vendor = strings.Trim(out.Vendor, `"`)

	return out
}

func (c *Catalog) preset(kind Kind, id string) Preset {
	out := Preset{ID: id, Name: strings.TrimPrefix(strings.TrimPrefix(id, vendorPrefix), profilePrefix)}
	out.Source = SourceVendor

	if strings.HasPrefix(id, profilePrefix) {
		out.Source = SourceProfile
	}

	if alias, found := c.own(kind, id, "alias"); found && alias != "" && alias != out.Name {
		out.Alias = alias
	}

	return out
}

// defaults answers the print and filament the printer preset names as its
// own, when each fits, and the first that fits otherwise.
func (c *Catalog) defaults(printer string, fits Compatible) (string, string) {
	var quality, filament string

	if strings.HasPrefix(printer, profilePrefix) {
		quality, filament = printer, printer
	} else {
		named, _ := c.own(Printer, printer, "default_print_profile")
		quality = vendorPrefix + named

		listed, _ := c.own(Printer, printer, "default_filament_profile")
		if names, err := splitList(listed); err == nil && len(names) > 0 {
			filament = vendorPrefix + names[0]
		}
	}

	if !slices.ContainsFunc(fits.Prints, func(held PrintPreset) bool { return held.ID == quality }) {
		quality = ""
		if len(fits.Prints) > 0 {
			quality = fits.Prints[0].ID
		}
	}

	fitting := func(held FilamentPreset) bool { return !slices.Contains(held.NotWith, quality) }

	if !slices.ContainsFunc(fits.Filaments, func(held FilamentPreset) bool {
		return held.ID == filament && fitting(held)
	}) {
		filament = ""

		if at := slices.IndexFunc(fits.Filaments, fitting); at >= 0 {
			filament = fits.Filaments[at].ID
		}
	}

	return quality, filament
}

// Check holds a selection to presets that exist and go together, and each
// override to PrusaSlicer's definition of the setting.
func (c *Catalog) Check(selection Selection, overrides map[string]string) error {
	fits, err := c.Compatible(selection.Printer)
	if err != nil {
		return err
	}

	if !slices.ContainsFunc(fits.Prints, func(held PrintPreset) bool { return held.ID == selection.Print }) {
		if !c.has(Print, selection.Print) {
			return fmt.Errorf("%w: there is no print preset %q", ErrPreset, selection.Print)
		}

		return fmt.Errorf("%w: the print preset %q does not fit the printer preset %q",
			ErrPreset, selection.Print, selection.Printer)
	}

	at := slices.IndexFunc(fits.Filaments, func(held FilamentPreset) bool { return held.ID == selection.Filament })

	switch {
	case at < 0 && !c.has(Filament, selection.Filament):
		return fmt.Errorf("%w: there is no filament preset %q", ErrPreset, selection.Filament)
	case at < 0:
		return fmt.Errorf("%w: the filament preset %q does not fit the printer preset %q",
			ErrPreset, selection.Filament, selection.Printer)
	case slices.Contains(fits.Filaments[at].NotWith, selection.Print):
		return fmt.Errorf("%w: the filament preset %q does not fit the print preset %q",
			ErrPreset, selection.Filament, selection.Print)
	}

	return c.checkOverrides(selection.Printer, overrides)
}

// CheckOwn holds a person's own preset to a print or filament preset that
// exists, and each of its values to a setting of that kind a job may change,
// checked as an override is. Whether a value names an extruder the printer
// has is checked when a job is sliced, as a preset fits more than one printer.
func (c *Catalog) CheckOwn(kind Kind, base string, values map[string]string) error {
	if kind != Print && kind != Filament {
		return fmt.Errorf("%w: a person's own preset is a print or a filament preset", ErrPreset)
	}

	section := options.SectionPrint
	if kind == Filament {
		section = options.SectionFilament
	}

	if !c.has(kind, base) {
		return fmt.Errorf("%w: there is no %s preset %q", ErrPreset, kind, base)
	}

	if len(values) > maxOverrides {
		return fmt.Errorf("%w: a preset changes at most %d settings", ErrPreset, maxOverrides)
	}

	var errs []error

	for _, key := range slices.Sorted(maps.Keys(values)) {
		if err := options.CheckOverride(key, values[key]); err != nil {
			errs = append(errs, fmt.Errorf("%w: %w", ErrPreset, err))

			continue
		}

		if options.SectionOf(key) != section {
			errs = append(errs, fmt.Errorf("%w: %s is not a setting of a %s preset", ErrPreset, key, kind))
		}
	}

	return errors.Join(errs...)
}

// maxOverrides bounds how many settings one job changes.
const maxOverrides = 512

func (c *Catalog) checkOverrides(printer string, overrides map[string]string) error {
	if len(overrides) > maxOverrides {
		return fmt.Errorf("%w: a job changes at most %d settings", ErrPreset, maxOverrides)
	}

	extruders := c.printerPreset(printer).Extruders

	var errs []error

	for _, key := range slices.Sorted(maps.Keys(overrides)) {
		value := overrides[key]
		if err := options.CheckOverride(key, value); err != nil {
			errs = append(errs, fmt.Errorf("%w: %w", ErrPreset, err))

			continue
		}

		if options.ExtruderIndex(key) {
			if n, err := strconv.Atoi(strings.TrimSpace(value)); err == nil && n > extruders {
				errs = append(errs, fmt.Errorf("%w: %s names extruder %d, and the printer has %d",
					ErrPreset, key, n, extruders))
			}
		}
	}

	return errors.Join(errs...)
}

// Values answers the settings a person may change, as the print and
// filament presets set them, with PrusaSlicer's default for each one they do
// not set.
func (c *Catalog) Values(selection Selection) (Values, error) {
	if !c.has(Print, selection.Print) {
		return Values{}, fmt.Errorf("%w: there is no print preset %q", ErrPreset, selection.Print)
	}

	if !c.has(Filament, selection.Filament) {
		return Values{}, fmt.Errorf("%w: there is no filament preset %q", ErrPreset, selection.Filament)
	}

	out := Values{Print: map[string]string{}, Filament: map[string]string{}}

	for _, held := range []struct {
		kind    Kind
		id      string
		section options.Section
		into    map[string]string
	}{
		{Print, selection.Print, options.SectionPrint, out.Print},
		{Filament, selection.Filament, options.SectionFilament, out.Filament},
	} {
		for _, key := range options.SafeKeys(held.section) {
			if text, found := c.value(held.kind, held.id, key); found {
				held.into[key] = text
			}
		}
	}

	return out, nil
}

// metaKeys are what a preset says about itself rather than about the print.
// The slicer has no use for them, and the print and filament presets would
// write over each other's.
var metaKeys = []string{ //nolint:gochecknoglobals // a fixed list.
	"inherits", "alias", "renamed_from", "compatible_printers", "compatible_printers_condition",
	"compatible_prints", "compatible_prints_condition",
}

// Config writes the config a job is sliced with: the printer preset, then the
// print preset, then the filament preset, then the job's overrides. The
// selection and the overrides must have passed Check.
func (c *Catalog) Config(selection Selection, overrides map[string]string) (string, error) {
	merged := map[string]string{}

	for _, part := range []struct {
		kind Kind
		id   string
		key  string
	}{
		{Printer, selection.Printer, "printer_settings_id"},
		{Print, selection.Print, "print_settings_id"},
		{Filament, selection.Filament, "filament_settings_id"},
	} {
		if !c.has(part.kind, part.id) {
			return "", fmt.Errorf("%w: there is no %s preset %q", ErrPreset, part.kind, part.id)
		}

		maps.Copy(merged, c.config(part.kind, part.id))

		if name, vendor := strings.CutPrefix(part.id, vendorPrefix); vendor {
			merged[part.key] = name
			if part.kind == Filament {
				merged[part.key] = quote(name)
			}
		}
	}

	for _, key := range metaKeys {
		delete(merged, key)
	}

	// A post-processing script would run a program on this server.
	delete(merged, "post_process")
	for key, value := range overrides {
		canonical, err := options.CanonicalOverride(key, value)
		if err != nil {
			return "", fmt.Errorf("%w: %w", ErrPreset, err)
		}

		merged[key] = canonical
	}

	perExtruder(merged, c.printerPreset(selection.Printer).Extruders)

	var out strings.Builder

	for _, key := range slices.Sorted(maps.Keys(merged)) {
		fmt.Fprintf(&out, "%s = %s\n", key, merged[key])
	}

	return out.String(), nil
}

// quote writes one item of a list setting in double quotes, the way
// PrusaSlicer writes filament_settings_id.
func quote(text string) string {
	return `"` + strings.NewReplacer(`\`, `\\`, `"`, `\"`, "\n", `\n`).Replace(text) + `"`
}

// perExtruder writes each setting that holds a value for every extruder
// once for each, as PrusaSlicer does for the extruders of a printer preset
// and when one filament is loaded in each extruder.
func perExtruder(config map[string]string, extruders int) {
	if extruders <= 1 {
		return
	}

	for key, value := range config {
		option, known := options.Setting(key)
		// default_filament_profile names the printer's own filament, and
		// PrusaSlicer leaves it as the bundle writes it.
		if key == "default_filament_profile" || (key != "filament_settings_id" && (!known || !option.PerExtruder)) {
			continue
		}

		if key == "filament_settings_id" {
			option.Kind = options.KindString
		}

		separator := ","
		if option.Kind == options.KindString {
			separator = ";"
		}

		if items, err := splitList(value); option.Kind == options.KindString && (err != nil || len(items) != 1) {
			continue
		} else if option.Kind != options.KindString && strings.Contains(value, ",") {
			continue
		}

		config[key] = strings.TrimSuffix(strings.Repeat(value+separator, extruders), separator)
	}
}
