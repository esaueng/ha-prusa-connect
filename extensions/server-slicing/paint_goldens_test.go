package main

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

// The browser tests read the painting PrusaSlicer wrote from copies of the
// threemf module's golden projects. A copy that drifts from the original
// would test the brush against painting nobody checked. The page's
// formatter lays the JSON out again, so it is compared by its content.
func TestThePagesPaintGoldensAreThreemfsOwn(t *testing.T) {
	t.Parallel()

	originals := filepath.Join("..", "threemf", "threemf", "testdata", "paint")
	copies := filepath.Join("ui", "src", "plate", "testdata", "paint")

	names, err := filepath.Glob(filepath.Join(copies, "*"))
	if err != nil {
		t.Fatal(err)
	}

	if len(names) != 4 {
		t.Fatalf("the page holds %d paint goldens, and threemf has 4: %v", len(names), names)
	}

	for _, name := range names {
		copied, readErr := os.ReadFile(name)
		if readErr != nil {
			t.Fatal(readErr)
		}

		original, readErr := os.ReadFile(filepath.Join(originals, filepath.Base(name)))
		if readErr != nil {
			t.Fatalf("%s has no original in threemf: %v", filepath.Base(name), readErr)
		}

		if !sameContent(t, name, copied, original) {
			t.Errorf("%s differs from threemf's", filepath.Base(name))
		}
	}
}

func sameContent(t *testing.T, name string, copied, original []byte) bool {
	t.Helper()

	if !strings.HasSuffix(name, ".json") {
		return bytes.Equal(copied, original)
	}

	var a, b any
	if err := json.Unmarshal(copied, &a); err != nil {
		t.Fatalf("%s: %v", name, err)
	}

	if err := json.Unmarshal(original, &b); err != nil {
		t.Fatalf("%s: %v", name, err)
	}

	return reflect.DeepEqual(a, b)
}
