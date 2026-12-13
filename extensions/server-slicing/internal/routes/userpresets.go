package routes

import (
	"errors"
	"net/http"
	"strings"

	"github.com/prusa3d/server-slicing/internal/presets"
	"github.com/prusa3d/server-slicing/internal/userpresets"
)

// UserPresetList is what GET /user-presets answers.
type UserPresetList struct {
	Items []listedUserPreset `json:"items"`
	// Max is how many presets one person keeps.
	Max int `json:"max"`
}

type listedUserPreset struct {
	userpresets.Preset

	Problem string `json:"problem,omitempty"`
}

func (s Service) listOwnPresets(w http.ResponseWriter, r *http.Request, state State, by string) {
	stored := state.Own.List(by)
	out := UserPresetList{Items: make([]listedUserPreset, 0, len(stored)), Max: userpresets.MaxPerPerson}
	if len(stored) > 0 {
		// A catalog that cannot be read leaves the list available for deletion.
		offer, err := state.Jobs.Presets(r.Context(), "")
		if err != nil {
			offer.Catalog = nil
		}
		for _, preset := range stored {
			out.Items = append(out.Items, listedUserPreset{
				Preset:  preset,
				Problem: ownPresetProblem(preset.Draft, offer.Catalog),
			})
		}
	}
	answer(w, http.StatusOK, out)
}

func ownPresetProblem(draft userpresets.Draft, catalog *presets.Catalog) string {
	if _, err := draft.Checked(); err != nil {
		return strings.TrimPrefix(err.Error(), userpresets.ErrInvalid.Error()+": ")
	}
	if catalog == nil || strings.HasPrefix(draft.Base, presets.VendorPrefix) && catalog.Bundle() == nil {
		return ""
	}
	return ownCatalogProblem(draft, catalog)
}

func ownCatalogProblem(draft userpresets.Draft, catalog *presets.Catalog) string {
	if err := catalog.CheckOwn(draft.Kind, draft.Base, draft.Values); err != nil {
		return strings.ReplaceAll(err.Error(), presets.ErrPreset.Error()+": ", "")
	}
	return ""
}

// putOwnPreset makes the person's preset under the id the page chose, or
// writes over it. The same request sent again is the same write. With
// create=only, a preset the person has is answered as it is.
func (s Service) putOwnPreset(w http.ResponseWriter, r *http.Request, state State, by string) {
	id := r.PathValue("id")
	if err := userpresets.CheckID(id); err != nil {
		refuseOwn(w, err)

		return
	}

	if state.Own.WasDeleted(by, id) {
		refuseOwn(w, userpresets.ErrDeleted)

		return
	}

	draft, ok := s.ownDraft(w, r, state)
	if !ok {
		return
	}

	createOnly := r.URL.Query().Get("create") == "only"
	preset, made, err := state.Own.Put(by, id, draft, createOnly)
	if err != nil {
		refuseOwn(w, err)

		return
	}

	status := http.StatusOK
	if made {
		status = http.StatusCreated
	}

	answer(w, status, preset)
}

func (s Service) deleteOwnPreset(w http.ResponseWriter, r *http.Request, state State, by string) {
	id := r.PathValue("id")
	var err error
	if r.URL.Query().Get("discard") == "legacy" {
		err = state.Own.DiscardLegacy(by, id)
	} else {
		err = state.Own.Delete(by, id)
	}
	if err != nil {
		refuseOwn(w, err)

		return
	}

	w.WriteHeader(http.StatusNoContent)
}

// ownDraft reads a preset from the body and holds it to the presets and the
// settings of the slicer a job with presets takes. A vendor base while the
// slicer's bundle cannot be read is refused as a refusal that may pass, as
// the preset may be whole.
func (s Service) ownDraft(w http.ResponseWriter, r *http.Request, state State) (userpresets.Draft, bool) {
	var draft userpresets.Draft
	if !readJSON(w, r, &draft) {
		return draft, false
	}

	draft, err := draft.Checked()
	if err != nil {
		refuseOwn(w, err)

		return draft, false
	}

	offer, ok := s.offer(w, r, state)
	if !ok {
		return draft, false
	}

	if strings.HasPrefix(draft.Base, presets.VendorPrefix) && offer.Catalog.Bundle() == nil {
		refuse(w, PresetsUnavailable, offer.Problem)

		return draft, false
	}

	if problem := ownCatalogProblem(draft, offer.Catalog); problem != "" {
		refuse(w, Invalid, problem)

		return draft, false
	}

	return draft, true
}

// refuseOwn answers what the store refused.
func refuseOwn(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, userpresets.ErrNotFound):
		refuse(w, PresetNotFound, err.Error())
	case errors.Is(err, userpresets.ErrDeleted):
		refuse(w, PresetDeleted, err.Error())
	case errors.Is(err, userpresets.ErrAlreadyMoved):
		refuse(w, PresetAlreadyMoved, err.Error())
	case errors.Is(err, userpresets.ErrFull):
		refuse(w, PresetsFull, err.Error())
	case errors.Is(err, userpresets.ErrTooLarge):
		refuse(w, PresetTooLarge, err.Error())
	case errors.Is(err, userpresets.ErrInvalid):
		refuse(w, Invalid, strings.TrimPrefix(err.Error(), userpresets.ErrInvalid.Error()+": "))
	default:
		refuse(w, StoreFailed, StoreFailed.Title)
	}
}
