package firmware

import (
	"strings"
	"testing"
)

// digestA and digestB stand in for GitHub's digests. Only their shape matters
// to the choice.
var (
	digestA = strings.Repeat("a", sha256Hex)
	digestB = strings.Repeat("b", sha256Hex)
)

func image(name string) Image {
	return Image{Name: name, SHA256: digestA, Size: 1}
}

// releasesAsPublished copies the shape of the Prusa-Firmware-Buddy releases:
// 9.x carries only the INDX builds, 8.0.3 carries every model, and the beta is
// marked a prerelease.
func releasesAsPublished() []Release {
	return []Release{
		{Version: "9.1.0", Images: []Image{
			image("COREONEL+_INDX_firmware_9.1.0.bbf"),
			image("COREONE_COREONE+GEN2_INDX_firmware_9.1.0.bbf"),
		}},
		{Version: "8.0.3", Images: []Image{
			image("COREONEL_COREONEL+_firmware_8.0.3.bbf"),
			image("COREONE_COREONE+GEN2_firmware_8.0.3.bbf"),
			image("COREONE_COREONE+GEN2_INDX_firmware_8.0.3.bbf"),
			image("MINI_english-czech_firmware_8.0.3.bbf"),
			image("MINI_english-german_firmware_8.0.3.bbf"),
			image("MK3.5_MK3.5S_firmware_8.0.3.bbf"),
			image("MK4_MK4S_MK3.9_MK3.9S_firmware_8.0.3.bbf"),
			image("XL_XL+_firmware_8.0.3.bbf"),
		}},
		{Version: "9.0.0", Images: []Image{image("COREONEL+_INDX_firmware_9.0.0.bbf")}},
		{Version: "8.0.4-beta", Prerelease: true, Images: []Image{
			image("COREONE_COREONE+GEN2_firmware_8.0.4-beta.bbf"),
		}},
		{Version: "8.0.2", Images: []Image{image("MK4_MK4S_MK3.9_MK3.9S_firmware_8.0.2.bbf")}},
	}
}

func TestChooseFindsTheNewestBuildOfEachLineup(t *testing.T) {
	t.Parallel()

	cases := []struct {
		model  string
		want   string
		reason string
	}{
		{model: "MK4S", want: "MK4_MK4S_MK3.9_MK3.9S_firmware_8.0.3.bbf"},
		{model: "MK3.9", want: "MK4_MK4S_MK3.9_MK3.9S_firmware_8.0.3.bbf"},
		{model: "MK3.5S", want: "MK3.5_MK3.5S_firmware_8.0.3.bbf"},
		{model: "XL", want: "XL_XL+_firmware_8.0.3.bbf"},
		{model: "CoreOne", want: "COREONE_COREONE+GEN2_firmware_8.0.3.bbf"},
		{model: "CoreOne_INDX", want: "COREONE_COREONE+GEN2_INDX_firmware_9.1.0.bbf"},
		{model: "CoreOneL", want: "COREONEL_COREONEL+_firmware_8.0.3.bbf"},
		{model: "CoreOneL_INDX", want: "COREONEL+_INDX_firmware_9.1.0.bbf"},
		{model: "MINI", reason: ReasonSeveralBuilds},
		{model: "IX", reason: ReasonUnknownModel},
		{model: "Unknown", reason: ReasonUnknownModel},
	}

	for _, tc := range cases {
		t.Run(tc.model, func(t *testing.T) {
			t.Parallel()

			got, reason := Choose(releasesAsPublished(), tc.model)
			if got.Name != tc.want || reason != tc.reason {
				t.Errorf("Choose(%s) = %q, %q, want %q, %q", tc.model, got.Name, reason, tc.want, tc.reason)
			}
		})
	}
}

// The model names are compared as whole tokens. COREONE is not the start of
// COREONEL, and MK4 is not the start of MK4S.
func TestChooseNeverMatchesAModelByPartOfItsName(t *testing.T) {
	t.Parallel()

	releases := []Release{{Version: "8.0.3", Images: []Image{
		image("COREONEL_firmware_8.0.3.bbf"),
		image("MK4S_firmware_8.0.3.bbf"),
	}}}

	for _, model := range []string{"CoreOne", "MK4"} {
		if got, reason := Choose(releases, model); reason != ReasonNoBuild {
			t.Errorf("Choose(%s) = %q, %q, want no build", model, got.Name, reason)
		}
	}
}

func TestChooseSkipsWhatItCannotTrust(t *testing.T) {
	t.Parallel()

	cases := []struct {
		name     string
		releases []Release
	}{
		{name: "a draft", releases: []Release{{Version: "8.0.3", Draft: true, Images: []Image{
			image("MK4_firmware_8.0.3.bbf"),
		}}}},
		{name: "a prerelease", releases: []Release{{Version: "8.0.3", Prerelease: true, Images: []Image{
			image("MK4_firmware_8.0.3.bbf"),
		}}}},
		{name: "a tagged version not marked a prerelease", releases: []Release{{Version: "8.0.3-RC1", Images: []Image{
			image("MK4_firmware_8.0.3-RC1.bbf"),
		}}}},
		{name: "an image without a digest", releases: []Release{{Version: "8.0.3", Images: []Image{
			{Name: "MK4_firmware_8.0.3.bbf", Size: 1},
		}}}},
		{name: "an image of another version", releases: []Release{{Version: "8.0.3", Images: []Image{
			image("MK4_firmware_8.0.2.bbf"),
		}}}},
		{name: "a model word nobody knows", releases: []Release{{Version: "8.0.3", Images: []Image{
			image("MK4_DEBUG_firmware_8.0.3.bbf"),
		}}}},
		{name: "an INDX build for a printer without INDX", releases: []Release{{Version: "8.0.3", Images: []Image{
			image("MK4_INDX_firmware_8.0.3.bbf"),
		}}}},
		{name: "a file that is not an image", releases: []Release{{Version: "8.0.3", Images: []Image{
			image("MK4_firmware_8.0.3.zip"),
		}}}},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()

			if got, reason := Choose(tc.releases, "MK4"); reason != ReasonNoBuild {
				t.Errorf("Choose = %q, %q, want no build", got.Name, reason)
			}
		})
	}
}

// Two builds for one model in the newest release are refused even when an
// older release has a single one: offering the older one would be a downgrade
// from what the person can install by hand.
func TestChooseRefusesTheNewestReleaseWhenItIsAmbiguous(t *testing.T) {
	t.Parallel()

	releases := []Release{
		{Version: "8.0.2", Images: []Image{image("MK4_firmware_8.0.2.bbf")}},
		{Version: "8.0.3", Images: []Image{
			image("MK4_firmware_8.0.3.bbf"),
			{Name: "MK4_MK4S_firmware_8.0.3.bbf", SHA256: digestB, Size: 1},
		}},
	}

	if got, reason := Choose(releases, "MK4"); reason != ReasonSeveralBuilds {
		t.Errorf("Choose = %q, %q, want several builds", got.Name, reason)
	}
}

func TestChooseOrdersByVersionAndNotByListOrder(t *testing.T) {
	t.Parallel()

	releases := []Release{
		{Version: "8.0.2", Images: []Image{image("MK4_firmware_8.0.2.bbf")}},
		{Version: "10.0.0", Images: []Image{image("MK4_firmware_10.0.0.bbf")}},
		{Version: "9.1.0", Images: []Image{image("MK4_firmware_9.1.0.bbf")}},
	}

	got, reason := Choose(releases, "MK4")
	if reason != "" || got.Version != "10.0.0" {
		t.Errorf("Choose = %q, %q, want 10.0.0", got.Version, reason)
	}
}
