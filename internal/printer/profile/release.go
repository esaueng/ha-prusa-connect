package profile

import "github.com/prusa3d/prusa-connect/sdk/connectorapi"

// A firmware update compares versions too, and the comparison stays here, so
// this package is still the one place that orders firmware versions. A release
// version is what a firmware catalogue names a build by, such as "8.0.3". It
// is never a reported label.

// IsStableRelease reports whether a catalogue version reads as a version and
// carries no prerelease tag. A beta, an alpha or a release candidate is never
// offered as an update.
func IsStableRelease(release string) bool {
	parsed, ok := parseVersion(release)

	return ok && len(parsed.prerelease) == 0
}

// CompareReleases orders two catalogue versions, returning -1, 0 or 1. ok is
// false when either does not read as a version.
func CompareReleases(a, b string) (order int, ok bool) {
	return compareBounds(a, b)
}

// Supersedes reports whether a catalogue release is a newer build than the
// firmware the printer reported. ok is false when either does not read as a
// version, and such a pair is never an update: a guess here would flash a
// printer with a build that may be older than the one it runs.
//
// Build metadata is ignored, so a printer that reports "6.2.4+8888" runs 6.2.4.
// A printer on "6.4.0-RC1" is offered 6.4.0.
func Supersedes(release string, reported connectorapi.FirmwareLabel) (newer bool, ok bool) {
	candidate, ok := parseVersion(release)
	if !ok {
		return false, false
	}

	running, ok := parseVersion(reported.String())
	if !ok {
		return false, false
	}

	return candidate.compare(running) > 0, true
}
