package main

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/prusa3d/prusa-connect/sdk/routesapi"
	"github.com/prusa3d/prusa-connect/sdk/wirerpc"

	"github.com/prusa3d/server-slicing/internal/routes"
	"github.com/prusa3d/server-slicing/internal/userpresets"
)

// presetRig is a module with the stand-in slicer and one saved profile, whose
// print and filament presets a person's own preset is made over. The
// stand-in ships no vendor bundle.
func presetRig(t *testing.T) rig {
	t.Helper()

	return presetRigIn(t, t.TempDir())
}

func presetRigIn(t *testing.T, dir string) rig {
	t.Helper()

	config, err := json.Marshal(map[string]any{
		"local_binaries":  []string{stand(t)},
		"github_releases": false,
		"stl_profiles": map[string]string{
			"petg": "printer_technology = FFF\nbed_shape = 0x0,200x0,200x200,0x200\n" +
				"max_print_height = 200\nnozzle_diameter = 0.4\ngcode_flavor = marlin2\n" +
				"filament_type = PETG\nlayer_height = 0.2\n",
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	r := configuredRig(t, config, wirerpc.Grants{Data: dir})
	eventually(t, "a slicer is listed", func() bool { return len(r.module.current().Slicers.Installed()) == 1 })

	return r
}

// put sends PUT /user-presets/{id} with the headers a browser sends, through
// the host's filter.
func (r rig) put(t *testing.T, who, id, body string) (int, userpresets.Preset, string) {
	t.Helper()

	response := r.call(t, routesapi.Request{
		Method: http.MethodPut, Path: "/user-presets/" + id, Principal: who, Body: []byte(body),
		Headers: map[string][]string{
			"Content-Type":    {"application/json"},
			"Idempotency-Key": {"dropped-by-the-host"},
			"Cookie":          {"session=dropped-by-the-host"},
		},
	})

	var preset userpresets.Preset
	if response.Status < 300 {
		if err := json.Unmarshal(response.Body, &preset); err != nil {
			t.Fatalf("PUT /user-presets/%s answered %d %s: %v", id, response.Status, response.Body, err)
		}
	}

	return response.Status, preset, string(response.Body)
}

const strongPrint = `{"kind":"print","name":"Strong","base":"profile:petg","values":{"perimeters":"4"}}`

func TestDiscardLegacyPresetThroughTheHost(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	path := filepath.Join(dir, "user-presets.json")
	const legacy = `[
		{"by":"` + alice + `","id":"old","kind":"print","name":"Old","base":"profile:missing","values":{}},
		{"by":"` + alice + `","id":"vendor","kind":"print","name":"Vendor","base":"vendor:MK4S","values":{}}
	]`
	if err := os.WriteFile(path, []byte(legacy), 0o600); err != nil {
		t.Fatal(err)
	}
	r := presetRigIn(t, dir)
	const invalid = `{"kind":"print","name":"Old","base":"profile:missing","values":{}}`
	const id = "moved-old"
	move := func(r rig, who, body string) int {
		return r.call(t, routesapi.Request{
			Method: http.MethodPut, Path: "/user-presets/" + id, Query: "create=only", Principal: who,
			Body: []byte(body), Headers: map[string][]string{"Content-Type": {"application/json"}},
		}).Status
	}
	if status := move(r, alice, invalid); status != http.StatusBadRequest {
		t.Fatalf("the invalid migration answered %d, want 400", status)
	}
	if status, _, body := r.put(t, alice, "valid", strongPrint); status != http.StatusCreated {
		t.Fatalf("creating a valid preset answered %d %s, want 201", status, body)
	}
	var list routes.UserPresetList
	if status := r.as(t, alice, http.MethodGet, "/user-presets", nil, &list); status != http.StatusOK ||
		len(list.Items) != 3 || list.Items[0].ID != "old" || list.Items[0].Problem == "" ||
		list.Items[1].ID != "vendor" || list.Items[1].Problem != "" ||
		list.Items[2].ID != "valid" || list.Items[2].Problem != "" {
		t.Fatalf("listing presets answered %d %+v, want a problem only on the invalid preset", status, list)
	}
	if status := r.as(t, alice, http.MethodDelete, "/user-presets/old", nil, nil); status != http.StatusNoContent {
		t.Fatalf("deleting the invalid stored preset answered %d, want 204", status)
	}
	if status := r.as(t, alice, http.MethodDelete, "/user-presets/"+id, nil, nil); status != http.StatusNotFound {
		t.Fatalf("deleting an absent preset answered %d, want 404", status)
	}
	for range 2 {
		response := r.call(t, routesapi.Request{
			Method: http.MethodDelete, Path: "/user-presets/" + id, Query: "discard=legacy", Principal: alice,
		})
		if response.Status != http.StatusNoContent {
			t.Fatalf("discarding the invalid migration answered %d %s, want 204", response.Status, response.Body)
		}
	}

	r = presetRigIn(t, dir)
	if status, _, body := r.put(t, alice, "old", strongPrint); status != http.StatusGone {
		t.Fatalf("rewriting the stored preset after restart answered %d %s, want 410", status, body)
	}
	for _, draft := range []string{invalid, strongPrint} {
		if status := move(r, alice, draft); status != http.StatusGone {
			t.Fatalf("a late migration after restart answered %d, want 410", status)
		}
	}
	if status, _, body := r.put(t, alice, id, invalid); status != http.StatusGone {
		t.Fatalf("a plain put to a deleted id answered %d %s, want 410", status, body)
	}
	if status := move(r, bob, strongPrint); status != http.StatusCreated {
		t.Fatalf("another person's migration answered %d, want 201", status)
	}
}

func TestListOwnPresetsWithoutASlicer(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	r := presetRigIn(t, dir)
	if status, _, body := r.put(t, alice, "valid", strongPrint); status != http.StatusCreated {
		t.Fatalf("creating a valid preset answered %d %s, want 201", status, body)
	}

	r = configuredRig(t, json.RawMessage(`{"github_releases":false}`), wirerpc.Grants{Data: dir})
	if status := r.as(t, alice, http.MethodGet, "/presets", nil, nil); status != http.StatusConflict {
		t.Fatalf("reading the catalog without a slicer answered %d, want 409", status)
	}
	var list routes.UserPresetList
	if status := r.as(t, alice, http.MethodGet, "/user-presets", nil, &list); status != http.StatusOK ||
		len(list.Items) != 1 || list.Items[0].ID != "valid" || list.Items[0].Problem != "" {
		t.Fatalf("listing without a slicer answered %d %+v, want the saved preset without a problem", status, list)
	}
}

// A create through the host carried an Idempotency-Key the host drops, so
// every create was refused.
func TestAPresetIsMadeAndWrittenByOnePutThroughTheHost(t *testing.T) {
	t.Parallel()

	r := presetRig(t)

	const id = "6f1c2a8e-8d0b-4c34-9a57-0b3f6c1d2e4f"

	status, first, body := r.put(t, alice, id, strongPrint)
	if status != http.StatusCreated || first.ID != id {
		t.Fatalf("the create answered %d %s", status, body)
	}

	status, again, body := r.put(t, alice, id, strongPrint)
	if status != http.StatusOK || again.ID != id {
		t.Fatalf("the same put again answered %d %s, want 200 and the same preset", status, body)
	}

	var list routes.UserPresetList
	if status = r.as(t, alice, http.MethodGet, "/user-presets", nil, &list); status != http.StatusOK ||
		len(list.Items) != 1 || list.Max != userpresets.MaxPerPerson {
		t.Fatalf("the list answered %d %+v, want the one preset", status, list)
	}

	if status = r.as(t, alice, http.MethodDelete, "/user-presets/"+id, nil, nil); status != http.StatusNoContent {
		t.Fatalf("the delete answered %d, want 204", status)
	}

	// A create sent before the delete and arriving after it makes nothing.
	status, _, body = r.put(t, alice, id, strongPrint)
	if status != http.StatusGone || !strings.Contains(body, routes.PresetDeleted.Name) {
		t.Fatalf("a late create of a deleted preset answered %d %s, want 410", status, body)
	}

	if status = r.as(t, alice, http.MethodGet, "/user-presets", nil, &list); status != http.StatusOK ||
		len(list.Items) != 0 {
		t.Fatalf("the list answered %d %+v after the delete", status, list)
	}
}

func TestAPersonCannotReadOrChangeAnothersPresets(t *testing.T) {
	t.Parallel()

	r := presetRig(t)

	status, _, body := r.put(t, alice, "a1", strongPrint)
	if status != http.StatusCreated {
		t.Fatalf("the create answered %d %s", status, body)
	}

	var list routes.UserPresetList
	for _, who := range []string{bob, root} {
		if status = r.as(t, who, http.MethodGet, "/user-presets", nil, &list); status != http.StatusOK ||
			len(list.Items) != 0 {
			t.Errorf("%s listed %d %+v, which are alice's", who, status, list)
		}

		if status = r.as(t, who, http.MethodDelete, "/user-presets/a1", nil, nil); status != http.StatusNotFound {
			t.Errorf("%s's delete of alice's preset answered %d, want 404", who, status)
		}
	}

	// bob's write of the same id makes bob's own, and alice's stays hers.
	status, _, body = r.put(t, bob, "a1", strings.Replace(strongPrint, "Strong", "Bob's", 1))
	if status != http.StatusCreated {
		t.Fatalf("bob's put of alice's id answered %d %s, want his own made", status, body)
	}

	if status = r.as(t, alice, http.MethodGet, "/user-presets", nil, &list); status != http.StatusOK ||
		len(list.Items) != 1 || list.Items[0].Name != "Strong" {
		t.Fatalf("alice's presets are %d %+v after bob wrote his", status, list)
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
		"a saved profile that is not there": `{"kind":"print","name":"A","base":"profile:nothing","values":{}}`,
		"a printer preset":                  `{"kind":"printer","name":"A","base":"profile:petg","values":{}}`,
		"an empty name":                     `{"kind":"print","name":" ","base":"profile:petg","values":{}}`,
	}

	for name, body := range refused {
		status, _, answer := r.put(t, alice, "k-"+strings.ReplaceAll(name, " ", "-"), body)
		if status != http.StatusBadRequest || !strings.Contains(answer, routes.Invalid.Name) {
			t.Errorf("%s answered %d %s, want 400 %s", name, status, answer, routes.Invalid.Name)
		}
	}

	if status, _, answer := r.put(t, alice, "a/b", strongPrint); status != http.StatusBadRequest &&
		status != http.StatusNotFound {
		t.Errorf("an id with a slash answered %d %s", status, answer)
	}

	status, _, answer := r.put(t, alice, "hot", `{"kind":"filament","name":"Hot","base":"profile:petg",`+
		`"values":{"temperature":"250"}}`)
	if status != http.StatusCreated {
		t.Fatalf("a filament preset answered %d %s", status, answer)
	}

	if status, _, _ = r.put(t, alice, "hot", `{"kind":"filament","name":"Hot",`+
		`"base":"profile:petg","values":{"temperature":"9999"}}`); status != http.StatusBadRequest {
		t.Fatalf("a put out of range answered %d, want 400", status)
	}
}

// A preset over a vendor preset was refused as invalid while the slicer's
// bundle could not be read, and the page took that as a refusal for good.
func TestAVendorBaseWithNoBundleIsARefusalThatMayPass(t *testing.T) {
	t.Parallel()

	r := presetRig(t)

	status, _, body := r.put(t, alice, "v1", `{"kind":"print","name":"Vendor","base":"vendor:0.20mm SPEED @MK4S",`+
		`"values":{}}`)
	if status != http.StatusServiceUnavailable || !strings.Contains(body, routes.PresetsUnavailable.Name) ||
		!strings.Contains(body, `"retryable":true`) {
		t.Fatalf("a vendor base with no bundle answered %d %s, want 503 %s", status, body,
			routes.PresetsUnavailable.Name)
	}
}

// A move from the module store that arrived after the person renamed the
// moved preset put the old draft back.
func TestALateMoveLeavesARenamedPresetAlone(t *testing.T) {
	t.Parallel()

	r := presetRig(t)

	move := func() (int, userpresets.Preset) {
		response := r.call(t, routesapi.Request{
			Method: http.MethodPut, Path: "/user-presets/moved-o1", Query: "create=only", Principal: alice,
			Body:    []byte(strongPrint),
			Headers: map[string][]string{"Content-Type": {"application/json"}},
		})

		var preset userpresets.Preset
		if response.Status < 300 {
			if err := json.Unmarshal(response.Body, &preset); err != nil {
				t.Fatal(err)
			}
		}

		return response.Status, preset
	}

	if status, _ := move(); status != http.StatusCreated {
		t.Fatalf("the move answered %d, want 201", status)
	}

	if status, _, body := r.put(t, alice, "moved-o1", strings.Replace(strongPrint, "Strong", "Renamed", 1)); status !=
		http.StatusOK {
		t.Fatalf("the rename answered %d %s", status, body)
	}

	if status, preset := move(); status != http.StatusOK || preset.Name != "Renamed" {
		t.Fatalf("a late move answered %d %+v, want 200 and the renamed preset untouched", status, preset)
	}

	discard := r.call(t, routesapi.Request{
		Method: http.MethodDelete, Path: "/user-presets/moved-o1", Query: "discard=legacy", Principal: alice,
	})
	if discard.Status != http.StatusConflict ||
		!strings.Contains(string(discard.Body), "server-slicing/PRESET_ALREADY_MOVED") {
		t.Errorf("stale discard answered %d %s, want 409 PRESET_ALREADY_MOVED", discard.Status, discard.Body)
	}
	if status, preset := move(); status != http.StatusOK || preset.Name != "Renamed" {
		t.Fatalf("a move after the stale discard answered %d %+v, want 200 and the renamed preset", status, preset)
	}
	if r.module.current().Own.WasDeleted(alice, "moved-o1") {
		t.Fatal("a stale discard remembered the moved preset as deleted")
	}

	if status := r.as(t, alice, http.MethodDelete, "/user-presets/moved-o1", nil, nil); status != http.StatusNoContent {
		t.Fatalf("the delete answered %d", status)
	}

	if status, _ := move(); status != http.StatusGone {
		t.Fatalf("a move of a deleted preset answered %d, want 410", status)
	}
}
