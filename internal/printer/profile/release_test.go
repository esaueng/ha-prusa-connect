package profile_test

import (
	"testing"

	"github.com/prusa3d/prusa-connect/internal/printer/profile"
	"github.com/prusa3d/prusa-connect/sdk/connectorapi"
)

func TestSupersedesOffersOnlyANewerBuild(t *testing.T) {
	t.Parallel()

	cases := []struct {
		name     string
		release  string
		reported string
		newer    bool
		ok       bool
	}{
		{name: "a newer patch", release: "8.0.3", reported: "8.0.2", newer: true, ok: true},
		{name: "a newer minor", release: "6.4.0", reported: "6.3.9", newer: true, ok: true},
		{name: "the same build", release: "8.0.3", reported: "8.0.3", ok: true},
		{name: "the same build with metadata", release: "6.2.4", reported: "6.2.4+8888", ok: true},
		{name: "an older build", release: "6.1.0", reported: "6.2.4+8888", ok: true},
		{name: "a release above its candidate", release: "6.4.0", reported: "6.4.0-RC1", newer: true, ok: true},
		{name: "a release below a newer major", release: "8.0.3", reported: "9.1.0", ok: true},
		{name: "an unreadable label", release: "8.0.3", reported: "unknown"},
		{name: "an unreadable release", release: "v8.0.3", reported: "8.0.2"},
		{name: "an empty label", release: "8.0.3", reported: ""},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()

			newer, ok := profile.Supersedes(tc.release, connectorapi.NewFirmwareLabel(tc.reported))
			if newer != tc.newer || ok != tc.ok {
				t.Errorf("Supersedes(%q, %q) = %v, %v, want %v, %v",
					tc.release, tc.reported, newer, ok, tc.newer, tc.ok)
			}
		})
	}
}

func TestIsStableReleaseRefusesEveryPrerelease(t *testing.T) {
	t.Parallel()

	cases := map[string]bool{
		"8.0.3":        true,
		"6.4":          true,
		"8.0.3-beta":   false,
		"6.4.0-RC1":    false,
		"6.2.0.alpha":  false,
		"v8.0.3":       false,
		"":             false,
		"8.0.3+build1": true,
	}

	for release, want := range cases {
		if got := profile.IsStableRelease(release); got != want {
			t.Errorf("IsStableRelease(%q) = %v, want %v", release, got, want)
		}
	}
}

func TestCompareReleasesOrdersByVersionAndNotByText(t *testing.T) {
	t.Parallel()

	order, ok := profile.CompareReleases("10.0.0", "9.1.0")
	if !ok || order != 1 {
		t.Errorf("10.0.0 against 9.1.0 = %d, %v, want 1, true", order, ok)
	}

	if _, ok = profile.CompareReleases("latest", "9.1.0"); ok {
		t.Error("an unreadable version was ordered")
	}
}
