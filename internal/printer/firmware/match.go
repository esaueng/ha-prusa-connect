// Package firmware finds the official firmware build for one printer model and
// fetches it with its checksum verified. It never talks to a printer: the
// application hands the verified file to the driver, which flashes it.
//
// The rules are in ADR-20261213-tre.
package firmware

import (
	"slices"
	"strings"

	"github.com/prusa3d/prusa-connect/internal/printer/profile"
)

// Why no build is offered for a printer. Each value is part of the API.
const (
	// ReasonUnknownModel is a model this table has no build name for.
	ReasonUnknownModel = "unknown_model"
	// ReasonNoBuild is a model no stable release carries a build for.
	ReasonNoBuild = "no_build"
	// ReasonSeveralBuilds is a release that carries more than one build for
	// the model, such as one per language. The server cannot choose for the
	// person, so it offers none.
	ReasonSeveralBuilds = "several_builds"
)

// indxToken marks the build for a printer with the INDX tool changer.
const indxToken = "INDX"

// buildSuffix separates the model names in a build's file name from its version.
const buildSuffix = "_firmware_"

// target is the file-name tokens that name one canonical model's build.
type target struct {
	// tokens are the names a build file uses for the model. A file matches
	// when it carries one of them.
	tokens []string
	// indx is whether the model's build is the INDX one.
	indx bool
}

// targets maps a canonical model from profiles.json to its build names. A
// model that is not here is never offered a build. The names come from the
// assets of the Prusa-Firmware-Buddy releases, such as
// "MK4_MK4S_MK3.9_MK3.9S_firmware_8.0.3.bbf" and
// "COREONEL+_INDX_firmware_9.1.0.bbf".
//
//nolint:gochecknoglobals // a fixed table, read-only after init.
var targets = map[string]target{
	"MK4":           {tokens: []string{"MK4"}},
	"MK4S":          {tokens: []string{"MK4S"}},
	"MK3.9":         {tokens: []string{"MK3.9"}},
	"MK3.9S":        {tokens: []string{"MK3.9S"}},
	"MK3.5":         {tokens: []string{"MK3.5"}},
	"MK3.5S":        {tokens: []string{"MK3.5S"}},
	"MINI":          {tokens: []string{"MINI"}},
	"XL":            {tokens: []string{"XL"}},
	"CoreOne":       {tokens: []string{"COREONE"}},
	"CoreOne_INDX":  {tokens: []string{"COREONE"}, indx: true},
	"CoreOneL":      {tokens: []string{"COREONEL", "COREONEL+"}},
	"CoreOneL_INDX": {tokens: []string{"COREONEL", "COREONEL+"}, indx: true},
}

// knownTokens are every model name a build file may carry. A file that names
// anything else is skipped, so a build for a printer this table does not know
// can never match by a shared word.
//
//nolint:gochecknoglobals // a fixed set, read-only after init.
var knownTokens = []string{
	"MK4", "MK4S", "MK3.9", "MK3.9S", "MK3.5", "MK3.5S", "MINI", "XL", "XL+",
	"COREONE", "COREONE+GEN2", "COREONEL", "COREONEL+", "IX",
}

// build is one firmware file of a release, read from its name.
type build struct {
	models  []string
	indx    bool
	variant string
	version string
}

// parseBuild reads a build file name such as
// "MINI_english-czech_firmware_8.0.3.bbf". ok is false for a name that does not
// follow the pattern or that names a model token this package does not know.
func parseBuild(name string) (parsed build, ok bool) {
	stem, isImage := strings.CutSuffix(name, ".bbf")
	if !isImage {
		return build{}, false
	}

	head, version, found := strings.Cut(stem, buildSuffix)
	if !found || head == "" || version == "" || strings.Contains(version, buildSuffix) {
		return build{}, false
	}

	parsed.version = version

	for token := range strings.SplitSeq(head, "_") {
		switch {
		case token == indxToken:
			parsed.indx = true
		case slices.Contains(knownTokens, token):
			parsed.models = append(parsed.models, token)
		case isLanguageVariant(token) && parsed.variant == "":
			parsed.variant = token
		default:
			return build{}, false
		}
	}

	return parsed, len(parsed.models) > 0
}

// isLanguageVariant is a token such as "english-czech", which the MINI builds
// carry because one build holds two languages.
func isLanguageVariant(token string) bool {
	first, second, found := strings.Cut(token, "-")
	if !found {
		return false
	}

	return isLowerWord(first) && isLowerWord(second)
}

func isLowerWord(word string) bool {
	if word == "" {
		return false
	}

	for _, r := range word {
		if r < 'a' || r > 'z' {
			return false
		}
	}

	return true
}

// fits reports whether a build is the one for the target model.
func (b build) fits(want target) bool {
	if b.indx != want.indx {
		return false
	}

	for _, token := range want.tokens {
		if slices.Contains(b.models, token) {
			return true
		}
	}

	return false
}

// Choose returns the newest stable build for a canonical model, or the reason
// there is none.
//
// The newest release that carries a build for the model is the one chosen.
// Each lineup has its own newest release: a release may carry builds for some
// models and not others. A release that carries more than one build for the
// model offers none, so a person never gets a build the server picked from
// several, such as the wrong language. Only an image with a SHA-256 digest is
// considered, because the download is checked against it.
func Choose(releases []Release, model string) (Image, string) {
	want, known := targets[model]
	if !known {
		return Image{}, ReasonUnknownModel
	}

	var (
		best     Image
		bestSeen bool
		several  string
	)

	for _, release := range releases {
		if release.Draft || release.Prerelease || !profile.IsStableRelease(release.Version) {
			continue
		}

		fitting := fittingImages(release, want)
		if len(fitting) == 0 {
			continue
		}

		if bestSeen {
			if order, ok := profile.CompareReleases(release.Version, best.Version); !ok || order <= 0 {
				continue
			}
		}

		if len(fitting) > 1 {
			several = release.Version
			bestSeen = true
			best = Image{Version: release.Version}

			continue
		}

		best, bestSeen, several = fitting[0], true, ""
	}

	switch {
	case !bestSeen:
		return Image{}, ReasonNoBuild
	case several != "":
		return Image{}, ReasonSeveralBuilds
	}

	return best, ""
}

// fittingImages is every image of one release that is the build for the target
// and names the release's own version.
func fittingImages(release Release, want target) []Image {
	var fitting []Image

	for _, image := range release.Images {
		parsed, ok := parseBuild(image.Name)
		if !ok || parsed.version != release.Version || image.SHA256 == "" || !parsed.fits(want) {
			continue
		}

		image.Version = release.Version
		image.ReleaseURL = release.URL
		image.PublishedAt = release.PublishedAt
		fitting = append(fitting, image)
	}

	return fitting
}
