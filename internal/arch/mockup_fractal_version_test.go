package arch_test

import (
	"os"
	"path/filepath"
	"regexp"
	"testing"
)

// The mockup image installs the Fractal release the server image bundles, by
// version. `module add` refuses a version the bundled manifest does not
// declare, and docker/mockup/start.sh runs under `set -e`, so a Fractal
// release that leaves the script behind stops every mockup node before its
// server starts.
var (
	mockupFractalVersion = regexp.MustCompile(`(?m)^VERSION=(\S+)$`)
	manifestVersion      = regexp.MustCompile(`(?m)^version:\s*(\S+)$`)
)

// TestTheMockupInstallsTheBundledFractalVersion is the gate.
func TestTheMockupInstallsTheBundledFractalVersion(t *testing.T) {
	t.Parallel()

	root := repoRoot(t)
	script, err := os.ReadFile(filepath.Join(root, "docker", "mockup", "start.sh"))
	if err != nil {
		t.Fatal(err)
	}
	manifest, err := os.ReadFile(filepath.Join(root, "packages", "fractal", "module.yaml"))
	if err != nil {
		t.Fatal(err)
	}

	asked := mockupFractalVersion.FindSubmatch(script)
	if asked == nil {
		t.Fatal("docker/mockup/start.sh sets no VERSION= line: the pattern no longer matches the script")
	}
	bundled := manifestVersion.FindSubmatch(manifest)
	if bundled == nil {
		t.Fatal("packages/fractal/module.yaml declares no version")
	}
	if string(asked[1]) != string(bundled[1]) {
		t.Errorf(
			"docker/mockup/start.sh installs Fractal %s, and the bundled packages/fractal/module.yaml declares %s",
			asked[1], bundled[1],
		)
	}
}
