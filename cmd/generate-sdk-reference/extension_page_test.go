package main

import (
	"os"
	"path/filepath"
	"slices"
	"testing"

	"gopkg.in/yaml.v3"

	"github.com/prusa3d/prusa-connect/sdk/manifest"
)

// placesManifest is a module.yaml with an entry limited to the printer the
// server runs on, one limited to a file type and one limited to neither. A
// tab in it asks for a cross-origin isolated page.
const placesManifest = `
name: display
kind: asset
license: MIT
ui:
  entry: ui/index.js
  library: ">=0.1.0 <1.0.0"
  contributes:
    device_tab:
      - id: display
        title: Display
        devices:
          resident: true
      - id: log
        title: Log
      - id: panel
        title: Panel
        cross_origin_isolated: true
    device_action:
      - id: wake
        title: Wake
        devices:
          resident: true
    file_tab:
      - id: plates
        title: Plates
        file_types: [.3mf]
`

// An extension page says where each entry of the ui block shows. It names the
// files and the printer an entry is limited to, and whether its page is
// cross-origin isolated.
func TestAppPlacesSayWhatAnEntryIsLimitedTo(t *testing.T) {
	t.Parallel()

	declared, err := manifest.Parse("module.yaml", []byte(placesManifest), yaml.Unmarshal)
	if err != nil {
		t.Fatalf("the manifest was refused: %v", err)
	}

	got := appPlaces(declared.UI)
	want := []string{
		"**Display**: a tab of its own on each printer's page, but only on the printer this server runs on",
		"**Log**: a tab of its own on each printer's page",
		"**Panel**: a tab of its own on each printer's page, as a cross-origin isolated page",
		"**Wake**: an item in the action menu of each printer's page, but only on the printer this server runs on",
		"**Plates**: a tab of its own on a file's page, for `.3mf`",
	}

	for _, line := range want {
		if !slices.Contains(got, line) {
			t.Errorf("the places do not hold %q; they are %q", line, got)
		}
	}
}

// An extension page names the module path a person installs the extension
// under. That is the path in its go.mod, whoever owns it. A bundle with no
// go.mod gets the path of the folder.
func TestTheModulePathIsTheOneGoModDeclares(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()

	got, err := modulePathOf(dir, "display")
	if err != nil || got != "github.com/prusa3d/display" {
		t.Errorf("a bundle alone is %q, %v", got, err)
	}

	file := filepath.Join(dir, "go.mod")
	declared := []byte("// A module.\nmodule github.com/someone/display\n\ngo 1.26\n")

	if err = os.WriteFile(file, declared, 0o600); err != nil {
		t.Fatal(err)
	}

	got, err = modulePathOf(dir, "display")
	if err != nil || got != "github.com/someone/display" {
		t.Errorf("a Go module is %q, %v", got, err)
	}

	if err = os.WriteFile(file, []byte("go 1.26\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	if got, err = modulePathOf(dir, "display"); err == nil {
		t.Errorf("a go.mod with no module path is %q", got)
	}
}
