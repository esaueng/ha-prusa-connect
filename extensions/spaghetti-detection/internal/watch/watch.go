// Package watch looks at the pictures the server stores while a printer
// prints, and raises an alert when several of them look like a failed print.
package watch

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"log/slog"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"github.com/prusa3d/prusa-connect/sdk/accessapi"
	"github.com/prusa3d/prusa-connect/sdk/busapi"
	"github.com/prusa3d/prusa-connect/sdk/deviceapi"
	"github.com/prusa3d/prusa-connect/sdk/event"
	"github.com/prusa3d/prusa-connect/sdk/storageapi"

	"github.com/esaueng/spaghetti-detection/internal/store"
	"github.com/esaueng/spaghetti-detection/internal/vision"
)

// Devices is the part of the host's device door this package uses.
type Devices interface {
	Get(ctx context.Context, params deviceapi.GetParams) (deviceapi.Device, error)
	Jobs(ctx context.Context, params deviceapi.JobsParams) (deviceapi.Jobs, error)
	Command(ctx context.Context, params deviceapi.CommandParams) (deviceapi.Result, error)
}

// Files reads a stored file.
type Files interface {
	Read(ctx context.Context, params storageapi.ReadParams) (storageapi.Chunk, error)
}

// Access answers whether somebody may do something.
type Access interface {
	Check(ctx context.Context, params accessapi.CheckParams) (accessapi.Decision, error)
}

// Bus publishes the events of this module.
type Bus interface {
	Emit(ctx context.Context, endpoint, key string, data any) error
}

// Detector scores a picture.
type Detector interface {
	Score(ctx context.Context, img image.Image) (float64, error)
	Confirm(ctx context.Context, img image.Image) (float64, error)
}

// Subscribe opens the host's event stream, as busapi.Subscribe does on the
// session.
type Subscribe func(ctx context.Context, params busapi.SubscribeParams, onWindow func(busapi.Window) error) error

// Deps is what a watcher works with.
type Deps struct {
	Devices   Devices
	Files     Files
	Access    Access
	Bus       Bus
	Subscribe Subscribe
	Detector  Detector
	// Ready answers whether the detector can look at a picture now.
	Ready func() bool
	Store *store.Store
	Log   *slog.Logger
	// Now is the clock, which a test replaces.
	Now func() time.Time
}

// The names this package shares with the host.
const (
	statePath     = "/state"
	statePrinting = "PRINTING"
	pauseVerb     = "core.command.pause_print"
	actionOperate = "operate"
	typeDevice    = "device"

	// AlertEndpoint is the event this module publishes, as module.yaml
	// declares it.
	AlertEndpoint = "alert"
)

// The bounds of what is kept in memory and read from the host.
const (
	// keepReadings is two hours of a camera that keeps a picture every 30
	// seconds.
	keepReadings = 240
	// maxPicture is the largest file that is read.
	maxPicture = 16 << 20
	// maxWaiting is how many cameras may wait for a look at once.
	maxWaiting = 512
	// stale is the age from which a picture says nothing about now.
	stale = 5 * time.Minute
	// quiet is how long a print is left alone after a person said it is fine.
	quiet = 10 * time.Minute
	// pausing is how long a printer may take to pause before a print that
	// still runs means that a person resumed it.
	pausing = 2 * time.Minute
)

// Problem is why the last picture of a printer was not looked at.
type Problem string

// The problems a look can meet.
const (
	// NoAnswer is a server that did not give the picture or the printer.
	NoAnswer Problem = "server"
	// NoPicture is a file that is no picture, or one too small to tell.
	NoPicture Problem = "picture"
	// Failed is anything else, which the log of the server names.
	Failed Problem = "failed"
)

// Reading is one picture that was looked at.
type Reading struct {
	ID     string
	Camera string
	Taken  time.Time
	Score  float64

	// shown is the picture as a page shows it. Only the newest of each camera
	// keep theirs.
	shown []byte
}

// View is what this package knows about one printer.
type View struct {
	// Job is the print the readings are of.
	Job      string
	JobName  string
	Readings []Reading
	// Pictured is when a camera of the printer last stored a picture.
	Pictured time.Time
	Problem  Problem
}

// HasPicture answers whether the picture of the reading is still held.
func (r Reading) HasPicture() bool { return r.shown != nil }

// snapshot is the payload of the event for one stored picture.
type snapshot struct {
	Camera  string `json:"camera"`
	Printer string `json:"printer"`
	Storage string `json:"storage"`
	Path    string `json:"path"`
	// Taken is when this server stored the picture. The clock of a camera may
	// be off by hours, so its own word for it is not read.
	Taken time.Time `json:"-"`
}

// Watcher follows the stored pictures of every printer.
type Watcher struct {
	deps Deps

	mu sync.Mutex
	// acting has one lock for each printer. It is held from the last look at
	// an alert until its pause is sent and noted, and while a person ends one.
	// So a person who ended an alert never sees the print pause after that.
	acting   map[string]*sync.Mutex
	printers map[string]*View
	// waiting are the pictures not looked at yet, the newest of each camera.
	waiting []snapshot
	wake    chan struct{}
}

// New returns a watcher that has seen nothing yet.
func New(deps Deps) *Watcher {
	return &Watcher{
		deps: deps, acting: map[string]*sync.Mutex{}, printers: map[string]*View{}, wake: make(chan struct{}, 1),
	}
}

// View is what is known about a printer now.
func (w *Watcher) View(id string) View {
	w.mu.Lock()
	defer w.mu.Unlock()

	p, ok := w.printers[id]
	if !ok {
		return View{}
	}

	v := *p
	v.Readings = slices.Clone(v.Readings)

	return v
}

// Picture is the camera and the picture of one reading.
func (w *Watcher) Picture(id, reading string) (camera string, data []byte, err error) {
	for _, r := range w.View(id).Readings {
		if r.ID == reading && r.shown != nil {
			return r.Camera, r.shown, nil
		}
	}

	return "", nil, store.ErrNotFound
}

// Dismiss ends an alert because a person says the print is fine. The print
// is left alone for a while, and only pictures from now on count. An alert
// whose pause is on its way to the printer ends once the printer answered.
func (w *Watcher) Dismiss(id, alert string) (store.Alert, error) {
	held := slices.ContainsFunc(w.deps.Store.Alerts(id), func(a store.Alert) bool { return a.ID == alert })
	if !held {
		return store.Alert{}, store.ErrNotFound
	}

	defer w.act(id)()

	return w.end(alert, store.Dismissed)
}

// end closes an alert that stands. One that is over stays as it is.
func (w *Watcher) end(alert string, why store.End) (store.Alert, error) {
	now := w.deps.Now()

	a, err := w.deps.Store.Change(alert, func(a *store.Alert) {
		if a.End == store.Stands {
			a.End, a.Ended = why, now.UTC()
		}
	})
	if err != nil {
		return store.Alert{}, fmt.Errorf("end the alert: %w", err)
	}

	return a, nil
}

// act takes the lock of one printer and answers what gives it back. A printer
// that is slow to pause keeps nobody from another one.
func (w *Watcher) act(id string) (release func()) {
	w.mu.Lock()

	lock, ok := w.acting[id]
	if !ok {
		lock = &sync.Mutex{}
		w.acting[id] = lock
	}

	w.mu.Unlock()
	lock.Lock()

	return lock.Unlock
}

// said is what the kept alerts of a printer say about a print: whether one
// stands, and when a person last ended one of this print. The time is zero
// when nobody did. The alerts are on the disk, so a restart changes nothing.
//
// It takes the alerts as they were at one moment. A person who ends an alert
// between two readings would leave none that stands and no time of an answer.
func said(alerts []store.Alert, job string) (standing bool, answered time.Time) {
	for _, a := range alerts {
		switch {
		case a.End == store.Stands:
			standing = true
		case a.Job == job && a.End != store.PrintEnded && a.Ended.After(answered):
			answered = a.Ended
		}
	}

	return standing, answered
}

// printer is the entry of a printer. The caller holds the lock.
func (w *Watcher) printer(id string) *View {
	p, ok := w.printers[id]
	if !ok {
		p = &View{}
		w.printers[id] = p
	}

	return p
}

// The wait before the stream is opened again after it failed. It doubles
// after each failure up to the ceiling.
const (
	firstRetry = time.Second
	lastRetry  = 30 * time.Second
)

// Run follows the event stream until ctx ends.
func (w *Watcher) Run(ctx context.Context) {
	var wait sync.WaitGroup

	wait.Go(func() { w.look(ctx) })
	defer wait.Wait()

	params := busapi.SubscribeParams{Types: []string{event.TypeCameraSnapshotCaptured, event.TypeDeviceJobSettled}}

	for pause := firstRetry; ctx.Err() == nil; {
		w.settle(ctx)

		err := w.deps.Subscribe(ctx, params, func(window busapi.Window) error {
			pause = firstRetry

			if window.Resync {
				w.settle(ctx)
			}

			for _, raw := range window.Events {
				w.take(ctx, raw)
			}

			params.Resume = window.Cursor

			return nil
		})

		if ctx.Err() != nil {
			return
		}

		w.deps.Log.WarnContext(ctx, "the stored pictures could not be followed, trying again",
			"error", err, "wait", pause)

		select {
		case <-ctx.Done():
		case <-time.After(pause):
		}

		pause = min(pause+pause, lastRetry)
	}
}

// settle catches up with what happened while nobody listened: a printer that
// was removed is forgotten, and an alert of a print that ended is over.
func (w *Watcher) settle(ctx context.Context) {
	for _, id := range w.deps.Store.Printers() {
		d, err := w.deps.Devices.Get(ctx, deviceapi.GetParams{ID: id})
		if err != nil || !d.Retired {
			continue
		}

		if err = w.deps.Store.Forget(id); err != nil {
			w.deps.Log.WarnContext(ctx, "a removed printer could not be forgotten", "printer", id, "error", err)
		}
	}

	for _, a := range w.deps.Store.Standing() {
		jobs, err := w.deps.Devices.Jobs(ctx, deviceapi.JobsParams{ID: a.Printer})
		if err != nil || (jobs.Current != nil && jobs.Current.ID == a.Job) {
			continue
		}

		w.over(ctx, a)
	}
}

// over ends an alert whose print is no longer running.
func (w *Watcher) over(ctx context.Context, a store.Alert) {
	if _, err := w.end(a.ID, store.PrintEnded); err != nil {
		w.deps.Log.WarnContext(ctx, "an alert could not be ended", "alert", a.ID, "error", err)
	}
}

// take reads one event. An event it cannot read is skipped, because a later
// server may add to them.
func (w *Watcher) take(ctx context.Context, raw json.RawMessage) {
	var e event.Envelope
	if err := json.Unmarshal(raw, &e); err != nil {
		w.deps.Log.DebugContext(ctx, "an event could not be read", "error", err)

		return
	}

	switch e.Type {
	case event.TypeCameraSnapshotCaptured:
		var s snapshot
		if err := json.Unmarshal(e.Data, &s); err == nil && s.Printer != "" && s.Camera != "" {
			s.Taken = e.Time
			w.queue(s)
		}
	case event.TypeDeviceJobSettled:
		var job event.JobSettled
		if err := json.Unmarshal(e.Data, &job); err != nil {
			return
		}

		for _, a := range w.deps.Store.Standing() {
			if a.Job == job.JobID {
				w.over(ctx, a)
			}
		}
	}
}

// queue notes a stored picture and leaves it for a look. A newer picture
// takes the place of an older one of the same camera that still waits.
func (w *Watcher) queue(s snapshot) {
	w.mu.Lock()

	p := w.printer(s.Printer)
	if s.Taken.After(p.Pictured) {
		p.Pictured = s.Taken
	}

	at := slices.IndexFunc(w.waiting, func(o snapshot) bool { return o.Camera == s.Camera && o.Printer == s.Printer })

	switch {
	case at >= 0:
		w.waiting[at] = s
	case len(w.waiting) < maxWaiting:
		w.waiting = append(w.waiting, s)
	}

	w.mu.Unlock()

	select {
	case w.wake <- struct{}{}:
	default:
	}
}

// next takes the picture that waited longest.
func (w *Watcher) next() (snapshot, bool) {
	w.mu.Lock()
	defer w.mu.Unlock()

	if len(w.waiting) == 0 {
		return snapshot{}, false
	}

	s := w.waiting[0]
	w.waiting = slices.Delete(w.waiting, 0, 1)

	return s, true
}

// look works through the waiting pictures, one at a time.
func (w *Watcher) look(ctx context.Context) {
	for {
		for s, ok := w.next(); ok && ctx.Err() == nil; s, ok = w.next() {
			err := w.check(ctx, s)
			if ctx.Err() != nil {
				return
			}

			w.note(s.Printer, err)

			if err != nil {
				w.deps.Log.WarnContext(ctx, "a stored picture could not be looked at",
					"printer", s.Printer, "camera", s.Camera, "error", err)
			}
		}

		select {
		case <-ctx.Done():
			return
		case <-w.wake:
		}
	}
}

// note keeps why the last look failed, or that it did not.
func (w *Watcher) note(id string, err error) {
	w.mu.Lock()
	defer w.mu.Unlock()

	p := w.printer(id)

	switch {
	case err == nil:
		p.Problem = ""
	case errors.Is(err, errHost):
		p.Problem = NoAnswer
	case errors.Is(err, vision.ErrFormat), errors.Is(err, vision.ErrPicture):
		p.Problem = NoPicture
	default:
		p.Problem = Failed
	}
}

// errHost marks something the server did not give.
var errHost = errors.New("ask the server")

// check looks at one picture, when the printer prints and a person did not
// turn it off.
func (w *Watcher) check(ctx context.Context, s snapshot) error {
	choices := w.deps.Store.Choices(s.Printer)
	if !choices.Enabled || !w.deps.Ready() || w.deps.Now().Sub(s.Taken) > stale {
		return nil
	}

	job, printing, err := w.printing(ctx, s.Printer)
	if err != nil || !printing {
		return err
	}

	w.begin(ctx, s.Printer, job)

	// A picture that waited may show the bed as the print before left it.
	if s.Taken.Before(job.Started) {
		return nil
	}

	data, err := w.read(ctx, s)
	if err != nil {
		return err
	}

	img, err := vision.Decode(data)
	if err != nil {
		return err //nolint:wrapcheck // it says what is wrong with the picture
	}

	score, err := w.deps.Detector.Score(ctx, img)
	if err != nil {
		return fmt.Errorf("score the picture: %w", err)
	}

	shown, err := vision.Shown(img)
	if err != nil {
		return err //nolint:wrapcheck // it says what is wrong with the picture
	}

	bad := Threshold(choices.Sensitivity)

	behind, alarming := w.add(s, score, shown, bad)
	if !alarming {
		return nil
	}

	opinion, err := w.deps.Detector.Confirm(ctx, img)
	if err != nil {
		return fmt.Errorf("confirm the score: %w", err)
	}

	if !confirmed(opinion, bad) {
		return nil
	}

	return w.raise(ctx, s.Printer, job, behind)
}

// printing answers the print a printer runs right now.
func (w *Watcher) printing(ctx context.Context, id string) (deviceapi.Job, bool, error) {
	d, err := w.deps.Devices.Get(ctx, deviceapi.GetParams{ID: id})
	if errors.Is(err, deviceapi.ErrNoDevice) {
		return deviceapi.Job{}, false, nil
	}

	if err != nil {
		return deviceapi.Job{}, false, fmt.Errorf("%w for the printer: %w", errHost, err)
	}

	var state string
	_ = json.Unmarshal(d.State[statePath], &state) // a printer that reports no state is not printing

	if !d.Connected || !strings.EqualFold(state, statePrinting) {
		return deviceapi.Job{}, false, nil
	}

	jobs, err := w.deps.Devices.Jobs(ctx, deviceapi.JobsParams{ID: id})
	if err != nil {
		return deviceapi.Job{}, false, fmt.Errorf("%w for the print: %w", errHost, err)
	}

	if jobs.Current == nil {
		return deviceapi.Job{}, false, nil
	}

	return *jobs.Current, true, nil
}

// begin starts the readings over for a new print, and ends the alerts that no
// longer hold: one of an earlier print, and one whose pause a person undid.
func (w *Watcher) begin(ctx context.Context, id string, job deviceapi.Job) {
	w.mu.Lock()

	if p := w.printer(id); p.Job != job.ID {
		*p = View{Job: job.ID, JobName: nameOf(job), Pictured: p.Pictured}
	}

	w.mu.Unlock()

	for _, a := range w.deps.Store.Standing() {
		switch {
		case a.Printer != id:
		case a.Job != job.ID:
			w.over(ctx, a)
		case a.Pause == store.Paused && w.deps.Now().Sub(a.Raised) > pausing:
			if _, err := w.end(a.ID, store.Resumed); err != nil {
				w.deps.Log.WarnContext(ctx, "an alert could not be ended", "alert", a.ID, "error", err)
			}
		}
	}
}

func nameOf(job deviceapi.Job) string {
	if job.DisplayName != "" {
		return job.DisplayName
	}

	return job.Path[strings.LastIndex(job.Path, "/")+1:]
}

// read is the bytes of a stored picture.
func (w *Watcher) read(ctx context.Context, s snapshot) ([]byte, error) {
	var data []byte

	for {
		chunk, err := w.deps.Files.Read(ctx, storageapi.ReadParams{
			Storage: s.Storage, Path: s.Path, Offset: int64(len(data)), Length: storageapi.MaxReadBytes,
		})
		if err != nil {
			return nil, fmt.Errorf("%w for the picture: %w", errHost, err)
		}

		if data = append(data, chunk.Data...); len(data) > maxPicture || chunk.Size > maxPicture {
			return nil, fmt.Errorf("%w: it is %d bytes", vision.ErrFormat, chunk.Size)
		}

		if chunk.EOF || len(chunk.Data) == 0 {
			return data, nil
		}
	}
}

// add keeps one reading. It answers the last readings of the camera, and
// whether they call for an alert.
func (w *Watcher) add(s snapshot, score float64, shown []byte, bad float64) (behind []Reading, alarming bool) {
	now := w.deps.Now()

	w.mu.Lock()
	defer w.mu.Unlock()

	p := w.printer(s.Printer)
	p.Readings = append(p.Readings, Reading{
		ID: strconv.FormatInt(s.Taken.UnixMilli(), 10) + "-" + s.Camera, Camera: s.Camera, Taken: s.Taken,
		Score: score, shown: shown,
	})

	if over := len(p.Readings) - keepReadings; over > 0 {
		p.Readings = slices.Delete(p.Readings, 0, over)
	}

	standing, answered := said(w.deps.Store.Alerts(s.Printer), p.Job)
	scores := []float64{}
	held := 0

	for i := len(p.Readings) - 1; i >= 0; i-- {
		r := &p.Readings[i]
		if r.Camera != s.Camera {
			continue
		}

		if held++; held > wanted {
			r.shown = nil

			continue
		}

		if r.Taken.After(answered) {
			behind = append(behind, *r)
			scores = append(scores, r.Score)
		}
	}

	slices.Reverse(behind)
	slices.Reverse(scores)

	return behind, suspicious(scores, bad) && !standing && !now.Before(answered.Add(quiet))
}

// raise keeps the alert, pauses the printer when a person allowed that, and
// tells the rest of the server.
func (w *Watcher) raise(ctx context.Context, id string, job deviceapi.Job, behind []Reading) error {
	last := behind[len(behind)-1]
	alert := store.Alert{
		ID: uuid.NewString(), Printer: id, Job: job.ID, JobName: nameOf(job),
		Raised: w.deps.Now().UTC(), Score: last.Score,
	}
	pictures := make([][]byte, 0, len(behind))

	for _, r := range behind {
		alert.Pictures = append(alert.Pictures, store.Picture{Camera: r.Camera, Taken: r.Taken, Score: r.Score})
		pictures = append(pictures, r.shown)
	}

	// The alert is kept before the pause, so that a pause nobody can explain
	// never happens.
	if err := w.deps.Store.Raise(alert, pictures); err != nil {
		return fmt.Errorf("raise the alert: %w", err)
	}

	alert.Pause = w.pause(ctx, alert)

	w.deps.Log.InfoContext(ctx, "a print looks like it failed",
		"printer", id, "job", job.ID, "score", last.Score, "pause", alert.Pause)

	if err := w.deps.Bus.Emit(ctx, AlertEndpoint, id, Raised{
		Alert: alert.ID, Printer: id, Camera: last.Camera, Job: job.ID, Score: last.Score,
		Paused: alert.Pause == store.Paused, Raised: alert.Raised,
	}); err != nil {
		w.deps.Log.WarnContext(ctx, "an alert could not be published", "alert", alert.ID, "error", err)
	}

	return nil
}

// Raised is the payload of the event an alert publishes. It names no file and
// no person, because everybody who may see this module reads it.
type Raised struct {
	Alert   string    `json:"alert"`
	Printer string    `json:"printer"`
	Camera  string    `json:"camera"`
	Job     string    `json:"job_id"`
	Score   float64   `json:"score"`
	Paused  bool      `json:"paused"`
	Raised  time.Time `json:"raised"`
}

// pause pauses the print of an alert, when a person gave this module the right
// to operate the printer. That grant is the switch. Nothing else records it.
//
// Only the first alert of a print does it. A later one means that a person
// looked at the print and let it go on, so it warns and leaves the print alone.
func (w *Watcher) pause(ctx context.Context, alert store.Alert) store.Pause {
	if slices.ContainsFunc(w.deps.Store.Alerts(alert.Printer), func(a store.Alert) bool {
		return a.Job == alert.Job && a.ID != alert.ID
	}) {
		return store.NotAsked
	}

	decision, err := w.deps.Access.Check(ctx, accessapi.CheckParams{
		Action: actionOperate, ObjectType: typeDevice, ObjectID: alert.Printer,
	})
	if err != nil {
		w.deps.Log.WarnContext(ctx, "the server did not say whether the printer may be paused",
			"printer", alert.Printer, "error", err)

		return w.noted(ctx, alert.ID, store.PauseFailed)
	}

	if !decision.Allowed {
		return store.NotAsked
	}

	// The looks took a while. A print that ended or that a person paused in
	// the meantime is left alone, and so is one the server cannot name: the
	// next print may be running by now.
	now, printing, err := w.printing(ctx, alert.Printer)
	if err != nil {
		w.deps.Log.WarnContext(ctx, "the server did not say what is printed, so it is not paused",
			"printer", alert.Printer, "error", err)

		return w.noted(ctx, alert.ID, store.PauseFailed)
	}

	if !printing || now.ID != alert.Job {
		return store.NotAsked
	}

	defer w.act(alert.Printer)()

	if !slices.ContainsFunc(w.deps.Store.Standing(), func(a store.Alert) bool { return a.ID == alert.ID }) {
		return store.NotAsked
	}

	result, err := w.deps.Devices.Command(ctx, deviceapi.CommandParams{ID: alert.Printer, Verb: pauseVerb})
	if err != nil || !result.OK {
		w.deps.Log.WarnContext(ctx, "the printer did not pause",
			"printer", alert.Printer, "reason", result.MachineReason, "error", err)

		return w.noted(ctx, alert.ID, store.PauseFailed)
	}

	return w.noted(ctx, alert.ID, store.Paused)
}

// noted keeps what became of a pause with its alert.
func (w *Watcher) noted(ctx context.Context, alert string, outcome store.Pause) store.Pause {
	if _, err := w.deps.Store.Change(alert, func(a *store.Alert) { a.Pause = outcome }); err != nil {
		w.deps.Log.WarnContext(ctx, "the outcome of a pause could not be kept", "alert", alert, "error", err)
	}

	return outcome
}
