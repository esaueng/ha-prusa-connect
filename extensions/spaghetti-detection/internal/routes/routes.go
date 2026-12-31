// Package routes is the HTTP surface of this module: the handlers, and the
// errors they answer with.
//
// The server decides who is calling and whether that person may call this
// module. Which printers they may see is asked here, for each request: a
// person who may not observe a printer reads the same answer as for one that
// does not exist, and a picture also takes the right to observe its camera.
package routes

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/prusa3d/prusa-connect/sdk/accessapi"
	"github.com/prusa3d/prusa-connect/sdk/routesapi"

	"github.com/esaueng/spaghetti-detection/internal/detector"
	"github.com/esaueng/spaghetti-detection/internal/store"
	"github.com/esaueng/spaghetti-detection/internal/watch"
)

// Access answers whether a person may do something.
type Access interface {
	Check(ctx context.Context, params accessapi.CheckParams) (accessapi.Decision, error)
}

// State is what the routes read once the host sent the settings. Detector,
// Store and Watcher are nil when Problem says why the module cannot work.
type State struct {
	Ready    bool
	Problem  string
	Detector *detector.Detector
	Store    *store.Store
	Watcher  *watch.Watcher
	// Background ends with the module. A download outlives its request.
	Background context.Context //nolint:containedctx // it is the life of the module, which State describes
}

// Service is what the handlers work with.
type Service struct {
	State  func() State
	Access Access
	Log    *slog.Logger
}

// The actions of the host's vocabulary these routes ask about.
const (
	observe   = "observe"
	operate   = "operate"
	configure = "configure_resource"
)

// maxBody bounds the body of a change, which is two short fields.
const maxBody = 4 << 10

// New is the whole HTTP surface of this module. Every path is relative to the
// address the host gives the module.
func New(s Service) http.Handler {
	mux := http.NewServeMux()

	mux.HandleFunc("GET /detector", s.acting(s.readDetector))
	mux.HandleFunc("POST /detector/download", s.acting(s.administering(s.download)))
	mux.HandleFunc("DELETE /detector", s.acting(s.administering(s.remove)))
	mux.HandleFunc("GET /alerts", s.acting(s.standing))
	mux.HandleFunc("GET /printers/{printer}", s.acting(s.on(observe, s.printer)))
	mux.HandleFunc("PUT /printers/{printer}", s.acting(s.on(operate, s.choose)))
	mux.HandleFunc("POST /printers/{printer}/alerts/{alert}/dismiss", s.acting(s.on(operate, s.dismiss)))
	mux.HandleFunc("GET /printers/{printer}/alerts/{alert}/pictures/{number}", s.acting(s.on(observe, s.alertPicture)))
	mux.HandleFunc("GET /printers/{printer}/readings/{reading}/picture", s.acting(s.on(observe, s.readingPicture)))

	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		refuse(w, NotFound, "this module serves no route at "+r.URL.Path)
	})

	return mux
}

// call is one request, with what every handler needs of it read already.
type call struct {
	by    string
	state State
	// printer is set on the routes of one printer.
	printer string
}

type handler func(w http.ResponseWriter, r *http.Request, c call)

// acting refuses a request the server attributed to nobody, and one that
// arrives before the module can answer it.
func (s Service) acting(next handler) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		by := routesapi.PrincipalOf(r)
		if strings.TrimSpace(by) == "" {
			refuse(w, NoPrincipal, "the host named no person for this request")

			return
		}

		state := s.State()

		switch {
		case !state.Ready:
			refuse(w, NotReady, "the host has not sent the settings yet. Try again in a moment.")
		case state.Problem != "":
			refuse(w, NoData, state.Problem)
		default:
			next(w, r, call{by: by, state: state})
		}
	}
}

// may asks the host whether a person may do something. It writes the refusal
// when the host does not say.
func (s Service) may(w http.ResponseWriter, r *http.Request, p accessapi.CheckParams) (allowed, answered bool) {
	decision, err := s.Access.Check(r.Context(), p)
	if err != nil {
		s.Log.WarnContext(r.Context(), "the server did not say what a person may do",
			"action", p.Action, "on", p.ObjectType+":"+p.ObjectID, "error", err)
		refuse(w, AccessUnknown, AccessUnknown.Title+". Try again in a moment.")

		return false, false
	}

	return decision.Allowed, true
}

func onDevice(by, action, device string) accessapi.CheckParams {
	return accessapi.CheckParams{Subject: by, Action: action, ObjectType: "device", ObjectID: device}
}

func onModules(by string) accessapi.CheckParams {
	return accessapi.CheckParams{Subject: by, Action: configure, ObjectType: "resource_kind", ObjectID: "sink"}
}

// on lets a request through that may take the action on the printer in its
// path. A printer the person may not observe is not found.
func (s Service) on(action string, next handler) handler {
	return func(w http.ResponseWriter, r *http.Request, c call) {
		c.printer = r.PathValue("printer")

		allowed, answered := s.may(w, r, onDevice(c.by, action, c.printer))
		if !answered {
			return
		}

		if !allowed && action != observe {
			sees, known := s.may(w, r, onDevice(c.by, observe, c.printer))
			if !known {
				return
			}

			if sees {
				refuse(w, NotOperator, "changing what is watched on this printer takes the right to operate it")

				return
			}
		}

		if !allowed {
			refuse(w, NotFound, "there is no printer "+c.printer)

			return
		}

		next(w, r, c)
	}
}

// administering refuses a person who may not configure modules.
func (s Service) administering(next handler) handler {
	return func(w http.ResponseWriter, r *http.Request, c call) {
		allowed, answered := s.may(w, r, onModules(c.by))
		if !answered {
			return
		}

		if !allowed {
			refuse(w, NotAdministrator, "downloading and deleting the detector takes configure_resource on modules")

			return
		}

		next(w, r, c)
	}
}

// Detector is the trained model this module looks with.
type Detector struct {
	Phase detector.Phase `json:"phase"`
	// Done and Total are bytes of the download.
	Done   int64           `json:"done"`
	Total  int64           `json:"total"`
	Failed detector.Reason `json:"failed,omitempty"`

	Name    string `json:"name"`
	Version string `json:"version"`
	Author  string `json:"author"`
	License string `json:"license"`
	Home    string `json:"home"`
	Terms   string `json:"terms"`
}

func detectorOf(d *detector.Detector) Detector {
	status, release := d.Status(), d.Release()

	return Detector{
		Phase: status.Phase, Done: status.Done, Total: status.Total, Failed: status.Failed,
		Name: release.Name, Version: release.Version, Author: release.Author, License: release.License,
		Home: release.Home, Terms: release.Terms,
	}
}

func (s Service) readDetector(w http.ResponseWriter, _ *http.Request, c call) {
	answer(w, http.StatusOK, detectorOf(c.state.Detector))
}

func (s Service) download(w http.ResponseWriter, _ *http.Request, c call) {
	if err := c.state.Detector.Download(c.state.Background); err != nil {
		refuse(w, DownloadRunning, err.Error())

		return
	}

	answer(w, http.StatusAccepted, detectorOf(c.state.Detector))
}

func (s Service) remove(w http.ResponseWriter, r *http.Request, c call) {
	if err := c.state.Detector.Remove(); err != nil {
		s.failed(w, r, err)

		return
	}

	answer(w, http.StatusOK, detectorOf(c.state.Detector))
}

// Reading is one picture that was looked at.
type Reading struct {
	ID     string    `json:"id"`
	Camera string    `json:"camera"`
	Taken  time.Time `json:"taken"`
	Score  float64   `json:"score"`
	// Picture is whether the picture of this reading can still be read.
	Picture bool `json:"picture"`
}

// Printer is what this module knows about one printer.
type Printer struct {
	Enabled     bool              `json:"enabled"`
	Sensitivity store.Sensitivity `json:"sensitivity"`
	// Threshold is the score from which a picture counts as bad.
	Threshold float64 `json:"threshold"`
	// MayChange is whether the caller may change the choices.
	MayChange bool `json:"may_change"`
	// Pauses is whether this module may pause the printer by itself. A person
	// allows it with a grant, and nothing in this module records it.
	Pauses bool `json:"pauses"`

	Detector detector.Phase `json:"detector"`

	Job      string    `json:"job,omitempty"`
	JobName  string    `json:"job_name,omitempty"`
	Readings []Reading `json:"readings"`
	// Pictured is when a camera of the printer last stored a picture, as far
	// as this module has seen since it started.
	Pictured time.Time     `json:"pictured,omitzero"`
	Problem  watch.Problem `json:"problem,omitempty"`

	Alerts []store.Alert `json:"alerts"`
}

func (s Service) printer(w http.ResponseWriter, r *http.Request, c call) {
	may, answered := s.may(w, r, onDevice(c.by, operate, c.printer))
	if !answered {
		return
	}

	s.about(w, r, c, may)
}

// about answers what this module knows about the printer. The empty subject
// of the second question is this module itself.
func (s Service) about(w http.ResponseWriter, r *http.Request, c call, may bool) {
	pauses, answered := s.may(w, r, onDevice("", operate, c.printer))
	if !answered {
		return
	}

	out := printerOf(c)
	out.MayChange, out.Pauses = may, pauses

	answer(w, http.StatusOK, out)
}

func printerOf(c call) Printer {
	choices, view := c.state.Store.Choices(c.printer), c.state.Watcher.View(c.printer)
	out := Printer{
		Enabled: choices.Enabled, Sensitivity: choices.Sensitivity, Threshold: watch.Threshold(choices.Sensitivity),
		Detector: c.state.Detector.Status().Phase,
		Job:      view.Job, JobName: view.JobName, Pictured: view.Pictured, Problem: view.Problem,
		Readings: make([]Reading, 0, len(view.Readings)), Alerts: c.state.Store.Alerts(c.printer),
	}

	for _, reading := range view.Readings {
		out.Readings = append(out.Readings, Reading{
			ID: reading.ID, Camera: reading.Camera, Taken: reading.Taken.UTC(), Score: reading.Score,
			Picture: reading.HasPicture(),
		})
	}

	return out
}

func (s Service) choose(w http.ResponseWriter, r *http.Request, c call) {
	body := json.NewDecoder(io.LimitReader(r.Body, maxBody))
	body.DisallowUnknownFields()

	var choices store.Choices
	if err := body.Decode(&choices); err != nil {
		refuse(w, Invalid, "the body is not the choices for a printer: "+err.Error())

		return
	}

	if !choices.Sensitivity.Valid() {
		refuse(w, Invalid, fmt.Sprintf("the sensitivity is %q and takes low, normal or high", choices.Sensitivity))

		return
	}

	if err := c.state.Store.Choose(c.printer, choices); err != nil {
		s.failed(w, r, err)

		return
	}

	s.about(w, r, c, true)
}

func (s Service) dismiss(w http.ResponseWriter, r *http.Request, c call) {
	if _, err := c.state.Watcher.Dismiss(c.printer, r.PathValue("alert")); err != nil {
		s.failed(w, r, err)

		return
	}

	s.about(w, r, c, true)
}

// Standing is the printers with an alert nobody ended yet.
type Standing struct {
	Items []StandingAlert `json:"items"`
}

// StandingAlert is one of them.
type StandingAlert struct {
	Printer string      `json:"printer"`
	Alert   string      `json:"alert"`
	Raised  time.Time   `json:"raised"`
	Pause   store.Pause `json:"pause,omitempty"`
}

// standing lists the alerts of the printers the person may observe. The page
// of the fleet reads it once for all its cards.
func (s Service) standing(w http.ResponseWriter, r *http.Request, c call) {
	out := Standing{Items: []StandingAlert{}}

	for _, a := range c.state.Store.Standing() {
		sees, answered := s.may(w, r, onDevice(c.by, observe, a.Printer))
		if !answered {
			return
		}

		if sees {
			out.Items = append(
				out.Items,
				StandingAlert{Printer: a.Printer, Alert: a.ID, Raised: a.Raised, Pause: a.Pause},
			)
		}
	}

	answer(w, http.StatusOK, out)
}

func (s Service) alertPicture(w http.ResponseWriter, r *http.Request, c call) {
	number, err := strconv.Atoi(r.PathValue("number"))
	if err != nil {
		refuse(w, Invalid, "the number of a picture is a whole number")

		return
	}

	picture, data, err := c.state.Store.Picture(c.printer, r.PathValue("alert"), number)
	if err != nil {
		s.failed(w, r, err)

		return
	}

	s.picture(w, r, c, picture.Camera, data)
}

func (s Service) readingPicture(w http.ResponseWriter, r *http.Request, c call) {
	camera, data, err := c.state.Watcher.Picture(c.printer, r.PathValue("reading"))
	if err != nil {
		s.failed(w, r, err)

		return
	}

	s.picture(w, r, c, camera, data)
}

// picture answers a picture to a person who may observe the camera it is
// from. Somebody may see a printer and not its camera.
func (s Service) picture(w http.ResponseWriter, r *http.Request, c call, camera string, data []byte) {
	sees, answered := s.may(w, r, onDevice(c.by, observe, camera))
	if !answered {
		return
	}

	if !sees {
		refuse(w, NotFound, "there is no such picture")

		return
	}

	w.Header().Set("Content-Type", "image/jpeg")
	w.Header().Set("Cache-Control", "private, max-age=86400, immutable")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(http.StatusOK)

	_, _ = w.Write(data) //nolint:gosec // a JPEG this module drew itself, answered as one
}

// failed answers an error of the store. Its own text names files of the
// server, so it goes to the log and not to the caller.
func (s Service) failed(w http.ResponseWriter, r *http.Request, err error) {
	if errors.Is(err, store.ErrNotFound) {
		refuse(w, NotFound, "there is nothing here with that id")

		return
	}

	s.Log.ErrorContext(r.Context(), "a request failed", "method", r.Method, "path", r.URL.Path, "error", err)
	refuse(w, StoreFailed, StoreFailed.Title+". Try again in a moment.")
}
