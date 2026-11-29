package jobs

import (
	"context"
	"strings"

	"github.com/prusa3d/server-slicing/internal/options"
	"github.com/prusa3d/server-slicing/internal/presets"
)

// Offer is the presets one installed slicer offers.
type Offer struct {
	// Slicer is the version whose vendor bundle the presets come from.
	Slicer  string
	Catalog *presets.Catalog
	// Problem says why the vendor's presets are missing, when they are, so
	// only the saved profiles are offered.
	Problem string
}

// Presets answers the presets of the slicer a job with presets would take:
// the one requested, or the default PrusaSlicer 2 otherwise.
func (m *Manager) Presets(ctx context.Context, requested string) (Offer, error) {
	chosen, err := m.chooseSlicer(requested, true, 0)
	if err != nil {
		return Offer{}, refuse(CodeNoSlicer, "%s", stlSlicerRequired)
	}

	offer := Offer{Slicer: chosen.Name()}

	var bundle *presets.Bundle

	if m.deps.Bundles != nil {
		bundle, err = m.deps.Bundles.Bundle(ctx, chosen.Binary, chosen.Args)
		if err != nil {
			offer.Problem = err.Error()
		}
	} else {
		offer.Problem = presets.ErrNoBundle.Error()
	}

	m.mu.Lock()
	defer m.mu.Unlock()

	if m.catalogs == nil {
		m.catalogs = map[*presets.Bundle]*presets.Catalog{}
	}

	catalog, found := m.catalogs[bundle]
	if !found {
		catalog = presets.NewCatalog(bundle, m.deps.STLProfiles)
		catalog.Log = m.deps.Log
		m.catalogs[bundle] = catalog
	}

	offer.Catalog = catalog

	return offer, nil
}

// checkPresets holds a job's presets to the catalog of the slicer that will
// slice it.
func (m *Manager) checkPresets(ctx context.Context, request Request) error {
	offer, err := m.Presets(ctx, request.Slicer)
	if err != nil {
		return err
	}

	if err = offer.Catalog.Check(*request.Presets, request.Overrides); err != nil {
		return refuse(CodeInvalid, "%s", presetMessage(err))
	}

	return nil
}

// configOf answers the config a configured job is sliced with: its saved
// profile, or its presets with its overrides.
func (m *Manager) configOf(ctx context.Context, job Job) (string, error) {
	if job.Presets == nil {
		profile, found := m.deps.STLProfiles[job.Profile]
		if !found {
			return "", fail(CodeNotAProject, "the selected STL profile is unavailable")
		}

		return profile, nil
	}

	offer, err := m.Presets(ctx, job.Slicer)
	if err != nil {
		return "", fail(CodeNoSlicer, "%s", stlSlicerRequired)
	}

	// The slicer or its bundle may have changed since the job was taken.
	if err = offer.Catalog.Check(*job.Presets, job.Overrides); err != nil {
		return "", fail(CodeSettingInvalid, "%s", presetMessage(err))
	}

	config, err := offer.Catalog.Config(*job.Presets, job.Overrides)
	if err != nil {
		return "", fail(CodeSettingInvalid, "%s", presetMessage(err))
	}

	return config, nil
}

// presetMessage is a refusal of the catalog without the words every one of
// them starts with.
func presetMessage(err error) string {
	var lines []string

	for line := range strings.SplitSeq(err.Error(), "\n") {
		for _, prefix := range []error{presets.ErrPreset, options.ErrSetting} {
			line = strings.ReplaceAll(line, prefix.Error()+": ", "")
		}

		lines = append(lines, line)
	}

	return strings.Join(lines, ". ")
}
