package threemf_test

import (
	"bytes"
	"errors"
	"os"
	"reflect"
	"testing"

	"github.com/prusa3d/threemf/threemf"
)

const modelConfigWithSettings = `<?xml version="1.0" encoding="UTF-8"?>
<config xmlns:x="urn:example">
 <object id="1" instances_count="1">
  <metadata type="object" key="name" value="Bracket"/>
  <metadata type="object" key="fill_density" value="40%"/>
  <metadata type="object" x:key="perimeters" x:value="8"/>
  <volume firstid="0" lastid="11">
   <metadata type="volume" key="name" value="Bracket"/>
   <metadata type="volume" key="" value="ignored"/>
   <metadata type="volume" key="volume_type" value="ModelPart"/>
   <metadata type="volume" key="matrix" value="1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1"/>
   <metadata type="volume" key="source_offset_x" value="5"/>
   <mesh edges_fixed="0" degenerate_facets="0" facets_removed="0" facets_reversed="0" backwards_edges="0"/>
  </volume>
  <volume firstid="12" lastid="23">
   <metadata type="volume" key="name" value="Box"/>
   <metadata type="volume" key="modifier" value="1"/>
   <metadata type="volume" key="volume_type" value="ParameterModifier"/>
   <metadata type="volume" key="perimeters" value="5"/>
   <metadata type="volume" key="Name" value="read as a setting"/>
  </volume>
  <volume firstid="24" lastid="35">
   <metadata type="volume" key="modifier" value="1"/>
  </volume>
 </object>
</config>
`

func TestModelSettingsReadsEachObjectAndPart(t *testing.T) {
	t.Parallel()

	data := zipOf(t, entry{"Metadata/Slic3r_PE_model.config", modelConfigWithSettings})

	got, err := threemf.ModelSettings(t.Context(), bytes.NewReader(data), int64(len(data)), threemf.Limits{})
	if err != nil {
		t.Fatalf("ModelSettings: %v", err)
	}

	want := []threemf.ObjectSettings{{
		Entry: "Metadata/Slic3r_PE_model.config", ID: 1, Name: "Bracket",
		Settings: []threemf.Setting{{Key: "fill_density", Value: "40%"}},
		Parts: []threemf.PartSettings{
			{Name: "Bracket", Type: threemf.PartModel},
			{Name: "Box", Type: threemf.PartModifier, Settings: []threemf.Setting{
				{Key: "perimeters", Value: "5"}, {Key: "Name", Value: "read as a setting"},
			}},
			{Type: threemf.PartModifier},
		},
	}}

	if !reflect.DeepEqual(got, want) {
		t.Fatalf("ModelSettings =\n%+v\nwant\n%+v", got, want)
	}
}

// PrusaSlicer finds the model config in any case and path spelling, and reads
// every entry of that name, so each is answered.
func TestModelSettingsReadsEverySpellingPrusaSlicerReads(t *testing.T) {
	t.Parallel()

	data := zipOf(t,
		entry{"Metadata/Slic3r_PE_model.config", modelConfigWithSettings},
		entry{`\metadata\SLIC3R_PE_MODEL.CONFIG`, `<config><object id="2">` +
			`<metadata type="object" key="infill_densty" value="1"/></object></config>`},
		entry{"Other/Slic3r_PE_model.config", `<config><object id="3"/></config>`},
	)

	got, err := threemf.ModelSettings(t.Context(), bytes.NewReader(data), int64(len(data)), threemf.Limits{})
	if err != nil {
		t.Fatalf("ModelSettings: %v", err)
	}

	if len(got) != 2 || got[1].ID != 2 || len(got[1].Settings) != 1 || got[1].Settings[0].Key != "infill_densty" {
		t.Fatalf("ModelSettings = %+v, and it reads the second spelling and skips the other folder", got)
	}
}

func TestModelSettingsReadsAPrusaSlicerProject(t *testing.T) {
	t.Parallel()

	data, err := os.ReadFile("testdata/prusaslicer-2.9.6-multibed.3mf")
	if err != nil {
		t.Fatal(err)
	}

	got, err := threemf.ModelSettings(t.Context(), bytes.NewReader(data), int64(len(data)), threemf.Limits{})
	if err != nil {
		t.Fatalf("ModelSettings: %v", err)
	}

	if len(got) == 0 || got[0].Name != "CubeA" || len(got[0].Parts) != 1 || len(got[0].Parts[0].Settings) != 0 {
		t.Fatalf("ModelSettings = %+v, and PrusaSlicer saved CubeA with one part and no settings", got)
	}
}

func TestModelSettingsRefusesAnUnreadableConfig(t *testing.T) {
	t.Parallel()

	data := zipOf(t, entry{"Metadata/Slic3r_PE_model.config", "<config><object id="})

	_, err := threemf.ModelSettings(t.Context(), bytes.NewReader(data), int64(len(data)), threemf.Limits{})
	if !errors.Is(err, threemf.ErrFormat) {
		t.Fatalf("ModelSettings = %v, and it answers ErrFormat", err)
	}

	big := zipOf(t, entry{"Metadata/Slic3r_PE_model.config", modelConfigWithSettings})

	_, err = threemf.ModelSettings(t.Context(), bytes.NewReader(big), int64(len(big)),
		threemf.Limits{MaxMetadataBytes: 64})
	if !errors.Is(err, threemf.ErrLimit) {
		t.Fatalf("ModelSettings = %v, and it answers ErrLimit for a config over the limit", err)
	}
}
