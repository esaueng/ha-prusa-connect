package watch

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"image"
	"image/jpeg"
	"log/slog"
	"strconv"
	"sync"
	"testing"
	"time"

	"github.com/prusa3d/prusa-connect/sdk/accessapi"
	"github.com/prusa3d/prusa-connect/sdk/busapi"
	"github.com/prusa3d/prusa-connect/sdk/deviceapi"
	"github.com/prusa3d/prusa-connect/sdk/event"
	"github.com/prusa3d/prusa-connect/sdk/storageapi"

	"github.com/esaueng/spaghetti-detection/internal/store"
)

// host is the server as this package sees it: one printer with one camera.
type host struct {
	mu       sync.Mutex
	now      time.Time
	state    string
	job      string
	retired  bool
	mayPause bool
	// started is when the print began. asked runs while the server is asked
	// whether the printer may be paused, and noJobs is what it then answers
	// about the prints. sent runs while the pause is on its way.
	started time.Time
	asked   func()
	sent    func()
	noJobs  error
	picture []byte
	windows chan busapi.Window

	// scores are given one after the other, and the last one again. second is
	// the second opinion.
	scores []float64
	second float64

	looks    int
	commands []string
	emitted  []Raised
}

func newHost(t *testing.T) *host {
	t.Helper()

	var picture bytes.Buffer
	if err := jpeg.Encode(&picture, image.NewGray(image.Rect(0, 0, 160, 90)), nil); err != nil {
		t.Fatal(err)
	}

	return &host{
		now: time.Date(2026, 12, 31, 12, 0, 0, 0, time.UTC), state: statePrinting, job: "job-1",
		picture: picture.Bytes(), windows: make(chan busapi.Window), second: 0.9,
	}
}

func (h *host) with(change func()) {
	h.mu.Lock()
	defer h.mu.Unlock()

	change()
}

func (h *host) Get(_ context.Context, p deviceapi.GetParams) (deviceapi.Device, error) {
	h.mu.Lock()
	defer h.mu.Unlock()

	if p.ID != "printer" {
		return deviceapi.Device{}, deviceapi.ErrNoDevice
	}

	return deviceapi.Device{
		ID: p.ID, Connected: true, Retired: h.retired,
		State: map[string]json.RawMessage{statePath: json.RawMessage(strconv.Quote(h.state))},
	}, nil
}

func (h *host) Jobs(context.Context, deviceapi.JobsParams) (deviceapi.Jobs, error) {
	h.mu.Lock()
	defer h.mu.Unlock()

	if h.job == "" || h.noJobs != nil {
		return deviceapi.Jobs{}, h.noJobs
	}

	return deviceapi.Jobs{Current: &deviceapi.Job{
		ID: h.job, Path: "usb/PART~1.BGC", DisplayName: "part.bgcode", Started: h.started,
	}}, nil
}

func (h *host) Command(_ context.Context, p deviceapi.CommandParams) (deviceapi.Result, error) {
	if h.sent != nil {
		h.sent()
	}

	h.mu.Lock()
	defer h.mu.Unlock()

	h.commands = append(h.commands, p.Verb)
	h.state = "PAUSED"

	return deviceapi.Result{OK: true}, nil
}

func (h *host) Read(_ context.Context, p storageapi.ReadParams) (storageapi.Chunk, error) {
	h.mu.Lock()
	defer h.mu.Unlock()

	if p.Path == "gone.jpg" {
		return storageapi.Chunk{}, storageapi.ErrNoFile
	}

	// In two parts, as a picture over the limit of one read arrives.
	from := int(p.Offset)
	to := min(from+len(h.picture)/2+1, len(h.picture))

	return storageapi.Chunk{Data: h.picture[from:to], Size: int64(len(h.picture)), EOF: to == len(h.picture)}, nil
}

func (h *host) Check(_ context.Context, p accessapi.CheckParams) (accessapi.Decision, error) {
	if h.asked != nil {
		h.asked()
	}

	h.mu.Lock()
	defer h.mu.Unlock()

	if p.Subject != "" || p.Action != "operate" || p.ObjectType != "device" || p.ObjectID != "printer" {
		return accessapi.Decision{}, accessapi.ErrInvalidQuestion
	}

	return accessapi.Decision{Allowed: h.mayPause}, nil
}

func (h *host) Emit(_ context.Context, endpoint, _ string, data any) error {
	h.mu.Lock()
	defer h.mu.Unlock()

	raised, ok := data.(Raised)
	if !ok || endpoint != AlertEndpoint {
		return errors.New("an event of another shape")
	}

	h.emitted = append(h.emitted, raised)

	return nil
}

func (h *host) Score(context.Context, image.Image) (float64, error) {
	h.mu.Lock()
	defer h.mu.Unlock()

	h.looks++
	score := h.scores[0]

	if len(h.scores) > 1 {
		h.scores = h.scores[1:]
	}

	return score, nil
}

func (h *host) Confirm(context.Context, image.Image) (float64, error) {
	h.mu.Lock()
	defer h.mu.Unlock()

	return h.second, nil
}

func (h *host) subscribe(ctx context.Context, _ busapi.SubscribeParams, onWindow func(busapi.Window) error) error {
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case window := <-h.windows:
			if err := onWindow(window); err != nil {
				return err
			}
		}
	}
}

func (h *host) clock() time.Time {
	h.mu.Lock()
	defer h.mu.Unlock()

	return h.now
}

func newWatcher(t *testing.T, h *host) *Watcher {
	t.Helper()

	return restarted(t, h, t.TempDir())
}

// restarted is a watcher with nothing in memory over what dir keeps.
func restarted(t *testing.T, h *host, dir string) *Watcher {
	t.Helper()

	kept, err := store.Open(dir)
	if err != nil {
		t.Fatal(err)
	}

	return New(Deps{
		Devices: h, Files: h, Access: h, Bus: h, Subscribe: h.subscribe, Detector: h,
		Ready: func() bool { return true }, Store: kept, Log: slog.New(slog.DiscardHandler), Now: h.clock,
	})
}

// taken lets half a minute pass and looks at the picture stored then.
func taken(t *testing.T, w *Watcher, h *host) {
	t.Helper()

	h.with(func() { h.now = h.now.Add(30 * time.Second) })

	if err := w.check(t.Context(), snapshot{
		Camera: "cam", Printer: "printer", Storage: "pictures", Path: "one.jpg", Taken: h.clock(),
	}); err != nil {
		t.Fatal(err)
	}
}

func TestTheRule(t *testing.T) {
	t.Parallel()

	for name, c := range map[string]struct {
		scores []float64
		want   bool
	}{
		"two pictures are not enough":      {[]float64{1, 1}, false},
		"two bad ones in a row":            {[]float64{0.1, 0.9, 0.9}, true},
		"a good one between two bad ones":  {[]float64{0.9, 0.1, 0.9}, true},
		"one bad one alone":                {[]float64{0.1, 0.1, 0.9}, false},
		"the newest is good again":         {[]float64{0.9, 0.9, 0.1}, false},
		"the bad ones are too long ago":    {[]float64{0.9, 0.9, 0.1, 0.1, 0.9}, false},
		"exactly the threshold counts":     {[]float64{0.85, 0.1, 0.85}, true},
		"just below the threshold doesn't": {[]float64{0.849, 0.849, 0.849}, false},
	} {
		if got := suspicious(c.scores, badNormal); got != c.want {
			t.Errorf("%s: %v", name, got)
		}
	}

	if !confirmed(0.75, badNormal) || confirmed(0.74, badNormal) || !confirmed(0.7, badHigh) {
		t.Error("the second opinion is held to the wrong bar")
	}
}

func TestAFailedPrintRaisesOneAlertAndIsNotPaused(t *testing.T) {
	t.Parallel()

	h := newHost(t)
	h.scores = []float64{0.1, 0.9, 0.95}
	w := newWatcher(t, h)

	for range 6 {
		taken(t, w, h)
	}

	alerts := w.deps.Store.Alerts("printer")
	if len(alerts) != 1 || len(h.emitted) != 1 {
		t.Fatalf("%d alerts and %d events", len(alerts), len(h.emitted))
	}

	a := alerts[0]
	if a.Job != "job-1" || a.JobName != "part.bgcode" || a.Score != 0.95 || a.Pause != store.NotAsked ||
		len(a.Pictures) != 3 {
		t.Errorf("the alert is %+v", a)
	}

	if len(h.commands) != 0 || h.emitted[0].Paused {
		t.Errorf("nobody allowed a pause and the printer got %v", h.commands)
	}

	if _, data, err := w.deps.Store.Picture("printer", a.ID, 2); err != nil || len(data) == 0 {
		t.Errorf("the newest picture behind it: %v", err)
	}
}

// The grant on the printer is the switch, and it is asked each time.
func TestAGrantedPrinterIsPaused(t *testing.T) {
	t.Parallel()

	h := newHost(t)
	h.scores, h.mayPause = []float64{0.9}, true
	w := newWatcher(t, h)

	for range 3 {
		taken(t, w, h)
	}

	if len(h.commands) != 1 || h.commands[0] != "core.command.pause_print" || !h.emitted[0].Paused {
		t.Fatalf("the printer got %v, and the event says %+v", h.commands, h.emitted)
	}

	if a := w.deps.Store.Alerts("printer")[0]; a.Pause != store.Paused || a.End != store.Stands {
		t.Fatalf("the alert is %+v", a)
	}

	// A paused print is not looked at.
	looks := h.looks
	taken(t, w, h)

	if h.looks != looks {
		t.Error("a paused print was looked at")
	}

	// A person resumes it: the alert is over, and the print is left alone
	// before it can raise another.
	h.with(func() { h.state, h.now = statePrinting, h.now.Add(5*time.Minute) })

	for range 5 {
		taken(t, w, h)
	}

	if a := w.deps.Store.Alerts("printer"); len(a) != 1 || a[0].End != store.Resumed {
		t.Fatalf("after the resume the alerts are %+v", a)
	}

	h.with(func() { h.now = h.now.Add(quiet) })
	taken(t, w, h)

	if a := w.deps.Store.Alerts("printer"); len(a) != 2 || a[0].Pause != store.NotAsked {
		t.Fatalf("a print that still looks bad after the quiet has %+v", a)
	}

	// The person let it go on, so the second alert only warns.
	if len(h.commands) != 1 {
		t.Fatalf("a resumed print got %v", h.commands)
	}
}

// What a person said about a print holds over a restart: the quiet, and that
// this print is not paused.
func TestARestartKeepsWhatAPersonSaid(t *testing.T) {
	t.Parallel()

	h := newHost(t)
	h.scores = []float64{0.9}
	dir := t.TempDir()
	w := restarted(t, h, dir)

	for range 3 {
		taken(t, w, h)
	}

	if _, err := w.Dismiss("printer", w.deps.Store.Alerts("printer")[0].ID); err != nil {
		t.Fatal(err)
	}

	h.with(func() { h.mayPause = true })
	w = restarted(t, h, dir)

	for range 19 {
		taken(t, w, h)
	}

	if a := w.deps.Store.Alerts("printer"); len(a) != 1 {
		t.Fatalf("within the quiet there are %d alerts", len(a))
	}

	taken(t, w, h)

	if a := w.deps.Store.Alerts("printer"); len(a) != 2 || len(h.commands) != 0 {
		t.Fatalf("after the quiet there are %d alerts, and the printer got %v", len(a), h.commands)
	}
}

// What happens while the server is asked for the right to pause counts.
func TestAPauseThatIsNoLongerRightIsNotSent(t *testing.T) {
	t.Parallel()

	for name, c := range map[string]struct {
		meanwhile func(t *testing.T, w *Watcher, h *host)
		pause     store.Pause
	}{
		"a person said the print is fine": {func(t *testing.T, w *Watcher, _ *host) {
			t.Helper()

			if _, err := w.Dismiss("printer", w.deps.Store.Alerts("printer")[0].ID); err != nil {
				t.Error(err)
			}
		}, store.NotAsked},
		"the next print started": {func(_ *testing.T, _ *Watcher, h *host) {
			h.with(func() { h.job = "job-2" })
		}, store.NotAsked},
		"the server cannot name the print": {func(_ *testing.T, _ *Watcher, h *host) {
			h.with(func() { h.job, h.noJobs = "job-2", context.DeadlineExceeded })
		}, store.PauseFailed},
	} {
		h := newHost(t)
		h.scores, h.mayPause = []float64{0.9}, true
		w := newWatcher(t, h)
		h.asked = func() { c.meanwhile(t, w, h) }

		for range 3 {
			taken(t, w, h)
		}

		if a := w.deps.Store.Alerts("printer"); len(a) != 1 || a[0].Pause != c.pause || len(h.commands) != 0 {
			t.Errorf("%s: the printer got %v, and the alerts are %+v", name, h.commands, a)
		}
	}
}

// A printer that takes long to pause holds up nobody at another printer. The
// person at the same printer hears what became of the pause.
func TestASlowPauseHoldsUpItsOwnPrinterOnly(t *testing.T) {
	t.Parallel()

	h := newHost(t)
	h.scores, h.mayPause = []float64{0.9}, true
	w := newWatcher(t, h)

	if err := w.deps.Store.Raise(store.Alert{ID: "other-alert", Printer: "other", Job: "job-9"}, nil); err != nil {
		t.Fatal(err)
	}

	same := make(chan store.Alert, 1)
	h.sent = func() {
		other := make(chan error, 1)

		go func() {
			_, err := w.Dismiss("other", "other-alert")
			other <- err
		}()

		select {
		case err := <-other:
			if err != nil {
				t.Error(err)
			}
		case <-time.After(10 * time.Second):
			t.Error("the alert of another printer waits for this pause")
		}

		id := w.deps.Store.Alerts("printer")[0].ID

		go func() {
			a, err := w.Dismiss("printer", id)
			if err != nil {
				t.Error(err)
			}

			same <- a
		}()
	}

	for range 3 {
		taken(t, w, h)
	}

	if a := <-same; a.Pause != store.Paused || a.End != store.Dismissed {
		t.Fatalf("the person was told %+v", a)
	}
}

// A person may end the alert at any moment of a look, and the quiet holds.
func TestAnAnswerDuringALookIsHeard(t *testing.T) {
	t.Parallel()

	for range 200 {
		h := newHost(t)
		h.scores = []float64{0.9}
		w := newWatcher(t, h)

		for range 3 {
			taken(t, w, h)
		}

		id := w.deps.Store.Alerts("printer")[0].ID
		done := make(chan struct{})

		go func() {
			defer close(done)

			if _, err := w.Dismiss("printer", id); err != nil {
				t.Error(err)
			}
		}()

		// One look after the other until the answer is kept. Without the
		// scoring around them, one of them sometimes meets it halfway.
		for looking := true; looking; {
			select {
			case <-done:
				looking = false
			default:
			}

			s := snapshot{Camera: "cam", Printer: "printer", Taken: h.clock()}
			if _, alarming := w.add(s, 0.9, nil, badNormal); alarming {
				t.Fatal("a print a person called fine calls for an alert at once")
			}
		}
	}
}

// A picture that waited while one print ended and the next began shows the
// end of the first.
func TestAPictureFromBeforeThePrintDoesNotCount(t *testing.T) {
	t.Parallel()

	h := newHost(t)
	h.scores = []float64{0.9, 0.1, 0.9}
	w := newWatcher(t, h)
	h.started = h.now.Add(45 * time.Second)

	for range 3 {
		taken(t, w, h)
	}

	if v := w.View("printer"); h.looks != 2 || len(v.Readings) != 2 || v.Job != "job-1" {
		t.Fatalf("%d looks and %+v", h.looks, v)
	}
}

func TestTheSecondOpinionCanCallItOff(t *testing.T) {
	t.Parallel()

	h := newHost(t)
	h.scores, h.second = []float64{0.9}, 0.5
	w := newWatcher(t, h)

	for range 4 {
		taken(t, w, h)
	}

	if a := w.deps.Store.Alerts("printer"); len(a) != 0 {
		t.Fatalf("%+v", a)
	}
}

func TestADismissedAlertLeavesThePrintAlone(t *testing.T) {
	t.Parallel()

	h := newHost(t)
	h.scores = []float64{0.9}
	w := newWatcher(t, h)

	for range 3 {
		taken(t, w, h)
	}

	id := w.deps.Store.Alerts("printer")[0].ID

	if _, err := w.Dismiss("another", id); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("the alert of another printer answered %v", err)
	}

	if a, err := w.Dismiss("printer", id); err != nil || a.End != store.Dismissed {
		t.Fatalf("%+v %v", a, err)
	}

	for range 19 {
		taken(t, w, h)
	}

	if a := w.deps.Store.Alerts("printer"); len(a) != 1 {
		t.Fatalf("within the quiet there are %d alerts", len(a))
	}

	taken(t, w, h)

	if a := w.deps.Store.Alerts("printer"); len(a) != 2 {
		t.Fatalf("after the quiet there are %d alerts", len(a))
	}
}

func TestANewPrintStartsOver(t *testing.T) {
	t.Parallel()

	h := newHost(t)
	h.scores = []float64{0.9}
	w := newWatcher(t, h)

	for range 3 {
		taken(t, w, h)
	}

	h.with(func() { h.job = "job-2" })
	taken(t, w, h)

	if a := w.deps.Store.Alerts("printer"); len(a) != 1 || a[0].End != store.PrintEnded {
		t.Fatalf("the alert of the print before is %+v", a)
	}

	if v := w.View("printer"); v.Job != "job-2" || len(v.Readings) != 1 {
		t.Fatalf("the new print starts with %+v", v)
	}

	// It is not held back by the quiet of the one before.
	taken(t, w, h)
	taken(t, w, h)

	if a := w.deps.Store.Alerts("printer"); len(a) != 2 {
		t.Fatalf("the new print has %d alerts", len(a)-1)
	}
}

func TestNothingIsLookedAtWhenThereIsNothingToSee(t *testing.T) {
	t.Parallel()

	for name, change := range map[string]func(h *host, w *Watcher){
		"an idle printer":  func(h *host, _ *Watcher) { h.state = "IDLE" },
		"a paused printer": func(h *host, _ *Watcher) { h.state = "PAUSED" },
		"no print":         func(h *host, _ *Watcher) { h.job = "" },
		"no detector":      func(_ *host, w *Watcher) { w.deps.Ready = func() bool { return false } },
		"a person said no": func(_ *host, w *Watcher) {
			_ = w.deps.Store.Choose("printer", store.Choices{Sensitivity: store.Normal})
		},
		"an unknown device": func(_ *host, _ *Watcher) {},
	} {
		h := newHost(t)
		h.scores = []float64{0.9}
		w := newWatcher(t, h)
		change(h, w)

		s := snapshot{Camera: "cam", Printer: "printer", Path: "one.jpg", Taken: h.now}
		if name == "an unknown device" {
			s.Printer = "gone"
		}

		if err := w.check(t.Context(), s); err != nil || h.looks != 0 {
			t.Errorf("%s: %d looks, %v", name, h.looks, err)
		}
	}
}

func TestAnOldPictureSaysNothing(t *testing.T) {
	t.Parallel()

	h := newHost(t)
	h.scores = []float64{0.9}
	w := newWatcher(t, h)

	if err := w.check(t.Context(), snapshot{
		Camera: "cam", Printer: "printer", Path: "one.jpg", Taken: h.now.Add(-stale - time.Second),
	}); err != nil || h.looks != 0 {
		t.Fatalf("%d looks, %v", h.looks, err)
	}
}

// Two cameras do not add up to one failure.
func TestEachCameraIsCountedByItself(t *testing.T) {
	t.Parallel()

	h := newHost(t)
	h.scores = []float64{0.9}
	w := newWatcher(t, h)

	for i := range 4 {
		if err := w.check(t.Context(), snapshot{
			Camera: "cam-" + strconv.Itoa(i%2), Printer: "printer", Path: "one.jpg", Taken: h.now,
		}); err != nil {
			t.Fatal(err)
		}
	}

	if a := w.deps.Store.Alerts("printer"); len(a) != 0 {
		t.Fatalf("two bad pictures of each of two cameras raised %+v", a)
	}
}

func TestOnlyTheNewestPicturesAreHeld(t *testing.T) {
	t.Parallel()

	h := newHost(t)
	h.scores = []float64{0.1}
	w := newWatcher(t, h)

	for range keepReadings + 5 {
		taken(t, w, h)
	}

	held := 0
	readings := w.View("printer").Readings

	for _, r := range readings {
		if r.HasPicture() {
			held++
		}
	}

	if len(readings) != keepReadings || held != wanted {
		t.Fatalf("%d readings with %d pictures", len(readings), held)
	}

	if _, data, err := w.Picture("printer", readings[len(readings)-1].ID); err != nil || len(data) == 0 {
		t.Errorf("the newest picture: %v", err)
	}

	if _, _, err := w.Picture("printer", readings[0].ID); !errors.Is(err, store.ErrNotFound) {
		t.Errorf("the oldest picture: %v", err)
	}
}

// frame is one event as the host writes it.
func frame(t *testing.T, kind string, at time.Time, data any) json.RawMessage {
	t.Helper()

	payload, err := json.Marshal(data)
	if err != nil {
		t.Fatal(err)
	}

	raw, err := json.Marshal(event.Envelope{Type: kind, Time: at, Data: payload})
	if err != nil {
		t.Fatal(err)
	}

	return raw
}

func eventually(t *testing.T, what string, is func() bool) {
	t.Helper()

	for deadline := time.Now().Add(10 * time.Second); time.Now().Before(deadline); time.Sleep(2 * time.Millisecond) {
		if is() {
			return
		}
	}

	t.Fatal("it never happened: " + what)
}

// The whole way: the server says a picture is stored, the watcher reads it,
// and the end of the print ends the alert. The camera's own clock is a day
// off, which changes nothing.
func TestTheEventStreamIsFollowed(t *testing.T) {
	t.Parallel()

	h := newHost(t)
	h.scores = []float64{0.9}
	w := newWatcher(t, h)

	ctx, cancel := context.WithCancel(t.Context())
	ended := make(chan struct{})

	go func() {
		defer close(ended)

		w.Run(ctx)
	}()

	for i := range 3 {
		h.with(func() { h.now = h.now.Add(30 * time.Second) })

		h.windows <- busapi.Window{Events: []json.RawMessage{
			json.RawMessage(`{"type":7}`),
			frame(t, event.TypeCameraSnapshotCaptured, h.clock(), map[string]any{
				"camera": "cam", "printer": "printer", "storage": "pictures", "path": "one.jpg",
				"taken": h.clock().Add(-24 * time.Hour),
			}),
		}}

		eventually(t, "the picture is looked at", func() bool { return len(w.View("printer").Readings) == i+1 })
	}

	eventually(t, "the alert", func() bool { return len(w.deps.Store.Standing()) == 1 })

	h.windows <- busapi.Window{Events: []json.RawMessage{
		frame(t, event.TypeCameraSnapshotCaptured, h.clock(), map[string]any{
			"camera": "cam", "printer": "printer", "storage": "pictures", "path": "gone.jpg",
		}),
	}}

	eventually(t, "the problem", func() bool { return w.View("printer").Problem == NoAnswer })

	h.windows <- busapi.Window{Events: []json.RawMessage{
		frame(t, event.TypeDeviceJobSettled, h.clock(), event.JobSettled{JobID: "job-1"}),
	}}

	eventually(t, "the end of the alert", func() bool { return len(w.deps.Store.Standing()) == 0 })

	cancel()
	<-ended
}

func TestARemovedPrinterIsForgotten(t *testing.T) {
	t.Parallel()

	h := newHost(t)
	h.scores = []float64{0.9}
	w := newWatcher(t, h)

	for range 3 {
		taken(t, w, h)
	}

	h.with(func() { h.retired = true })
	w.settle(t.Context())

	if got := w.deps.Store.Printers(); len(got) != 0 {
		t.Fatalf("it still keeps %v", got)
	}
}
