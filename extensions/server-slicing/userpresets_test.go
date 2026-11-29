package main

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/prusa3d/prusa-connect/sdk/routesapi"
	"github.com/prusa3d/prusa-connect/sdk/wirerpc"

	"github.com/prusa3d/server-slicing/internal/routes"
	"github.com/prusa3d/server-slicing/internal/userpresets"
)

// presetRig is a module with the stand-in slicer and one saved profile, whose
// print and filament presets a person's own preset is made over.
func presetRig(t *testing.T) rig {
	t.Helper()

	config, err := json.Marshal(map[string]any{
		"local_binaries":  []string{stand(t)},
		"github_releases": false,
		"stl_profiles": map[string]string{
			"petg": "printer_technology = FFF\nbed_shape = 0x0,200x0,200x200,0x200\n" +
				"max_print_height = 200\nnozzle_diameter = 0.4\ngcode_flavor = marlin2\nfilament_type = PETG\nlayer_height = 0.2\n",
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	r := configuredRig(t, config, wirerpc.Grants{Data: t.TempDir()})
	eventually(t, "a slicer is listed", func() bool { return len(r.module.current().Slicers.Installed()) == 1 })

	return r
}

// create sends POST /user-presets with an idempotency key.
func (r rig) create(t *testing.T, who, key, body string) (int, userpresets.Preset, string) {
	t.Helper()

	response := r.call(t, routesapi.Request{
		Method: http.MethodPost, Path: "/user-presets", Principal: who, Body: []byte(body),
		Headers: map[string][]string{routes.IdempotencyKey: {key}},
	})

	var preset userpresets.Preset
	if response.Status < 300 {
		if err := json.Unmarshal(response.Body, &preset); err != nil {
			t.Fatalf("POST /user-presets answered %d %s: %v", response.Status, response.Body, err)
		}
	}

	return response.Status, preset, string(response.Body)
}

const strongPrint = `{"kind":"print","name":"Strong","base":"profile:petg","values":{"perimeters":"4"}}`

func TestACreateSentAgainWithItsKeyAnswersThePresetItMade(t *testing.T) {
	t.Parallel()

	r := presetRig(t)

	status, first, body := r.create(t, alice, "save-1", strongPrint)
	if status != http.StatusCreated || first.ID == "" {
		t.Fatalf("the create answered %d %s", status, body)
	}

	status, again, body := r.create(t, alice, "save-1", strongPrint)
	if status != http.StatusOK || again.ID != first.ID {
		t.Fatalf("the retry answered %d %s, want 200 and preset %s", status, body, first.ID)
	}

	status, _, body = r.create(t, alice, "save-1", strings.Replace(strongPrint, "Strong", "Other", 1))
	if status != http.StatusConflict || !strings.Contains(body, routes.KeyReused.Name) {
		t.Fatalf("the key with another preset answered %d %s", status, body)
	}

	status = r.call(t, routesapi.Request{
		Method: http.MethodPost, Path: "/user-presets", Principal: alice, Body: []byte(strongPrint),
	}).Status
	if status != http.StatusBadRequest {
		t.Fatalf("a create without a key answered %d, want 400", status)
	}

	var list routes.UserPresetList
	if status = r.as(t, alice, http.MethodGet, "/user-presets", nil, &list); status != http.StatusOK ||
		len(list.Items) != 1 || list.Max != userpresets.MaxPerPerson {
		t.Fatalf("the list answered %d %+v, want the one preset", status, list)
	}
}

func TestAPersonCannotReadOrChangeAnothersPresets(t *testing.T) {
	t.Parallel()

	r := presetRig(t)

	status, ann, body := r.create(t, alice, "k", strongPrint)
	if status != http.StatusCreated {
		t.Fatalf("the create answered %d %s", status, body)
	}

	var list routes.UserPresetList
	if status = r.as(t, bob, http.MethodGet, "/user-presets", nil, &list); status != http.StatusOK ||
		len(list.Items) != 0 {
		t.Fatalf("bob listed %d %+v, which are alice's", status, list)
	}

	// alice's key names nothing of bob's: his create with it makes his own.
	status, his, body := r.create(t, bob, "k", strongPrint)
	if status != http.StatusCreated || his.ID == ann.ID {
		t.Fatalf("bob's create with alice's key answered %d %s", status, body)
	}

	// An administrator sees no one else's presets either.
	if status = r.as(t, root, http.MethodGet, "/user-presets", nil, &list); status != http.StatusOK ||
		len(list.Items) != 0 {
		t.Fatalf("root listed %d %+v, which are alice's", status, list)
	}

	for _, who := range []string{bob, root} {
		if status = r.as(t, who, http.MethodPut, "/user-presets/"+ann.ID,
			[]byte(strings.Replace(strongPrint, "Strong", "Mine", 1)), nil); status != http.StatusNotFound {
			t.Errorf("%s's put over alice's preset answered %d, want 404", who, status)
		}

		if status = r.as(t, who, http.MethodDelete, "/user-presets/"+ann.ID, nil, nil); status != http.StatusNotFound {
			t.Errorf("%s's delete of alice's preset answered %d, want 404", who, status)
		}
	}

	if status = r.as(t, alice, http.MethodGet, "/user-presets", nil, &list); status != http.StatusOK ||
		len(list.Items) != 1 || list.Items[0].ID != ann.ID || list.Items[0].Name != "Strong" {
		t.Fatalf("alice's presets are %d %+v after bob and root tried", status, list)
	}

	var renamed userpresets.Preset
	if status = r.as(t, alice, http.MethodPut, "/user-presets/"+ann.ID,
		[]byte(strings.Replace(strongPrint, "Strong", "Stronger", 1)), &renamed); status != http.StatusOK ||
		renamed.ID != ann.ID || renamed.Name != "Stronger" {
		t.Fatalf("alice's own put answered %d %+v", status, renamed)
	}

	if status = r.as(t, alice, http.MethodDelete, "/user-presets/"+ann.ID, nil, nil); status != http.StatusNoContent {
		t.Fatalf("alice's own delete answered %d, want 204", status)
	}
}

func TestAPresetIsHeldToThePresetsAndTheSettingsAJobTakes(t *testing.T) {
	t.Parallel()

	r := presetRig(t)

	refused := map[string]string{
		"a setting no job may change": `{"kind":"print","name":"A","base":"profile:petg",` +
			`"values":{"start_gcode":"M104 S0"}}`,
		"a value out of range": `{"kind":"print","name":"A","base":"profile:petg","values":{"perimeters":"-3"}}`,
		"a filament setting in a print preset": `{"kind":"print","name":"A","base":"profile:petg",` +
			`"values":{"temperature":"250"}}`,
		"a base that is not there": `{"kind":"print","name":"A","base":"vendor:nothing","values":{}}`,
		"a printer preset":         `{"kind":"printer","name":"A","base":"profile:petg","values":{}}`,
		"an empty name":            `{"kind":"print","name":" ","base":"profile:petg","values":{}}`,
	}

	for name, body := range refused {
		status, _, answer := r.create(t, alice, "k-"+strings.ReplaceAll(name, " ", "-"), body)
		if status != http.StatusBadRequest || !strings.Contains(answer, routes.Invalid.Name) {
			t.Errorf("%s answered %d %s, want 400 %s", name, status, answer, routes.Invalid.Name)
		}
	}

	status, made, answer := r.create(t, alice, "ok", `{"kind":"filament","name":"Hot","base":"profile:petg",`+
		`"values":{"temperature":"250"}}`)
	if status != http.StatusCreated {
		t.Fatalf("a filament preset answered %d %s", status, answer)
	}

	if status = r.as(t, alice, http.MethodPut, "/user-presets/"+made.ID, []byte(`{"kind":"filament","name":"Hot",`+
		`"base":"profile:petg","values":{"temperature":"9999"}}`), nil); status != http.StatusBadRequest {
		t.Fatalf("a put out of range answered %d, want 400", status)
	}
}
