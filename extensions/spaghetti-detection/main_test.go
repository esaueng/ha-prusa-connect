package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"image"
	"image/color"
	"image/draw"
	"image/jpeg"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/prusa3d/prusa-connect/sdk/accessapi"
	"github.com/prusa3d/prusa-connect/sdk/busapi"
	"github.com/prusa3d/prusa-connect/sdk/deviceapi"
	"github.com/prusa3d/prusa-connect/sdk/event"
	"github.com/prusa3d/prusa-connect/sdk/routesapi"
	"github.com/prusa3d/prusa-connect/sdk/storageapi"
	"github.com/prusa3d/prusa-connect/sdk/wirerpc"

	"github.com/esaueng/spaghetti-detection/internal/detector"
	"github.com/esaueng/spaghetti-detection/internal/routes"
	"github.com/esaueng/spaghetti-detection/internal/store"
)

// The module, driven the way the host drives it: the method set main.go
// builds, configured once with settings and grants, and then called. The model
// is the small one of testdata, which finds a red picture bad.

// The people of the tests. alice operates the printer mk4, bob only sees it,
// carol sees it and not its camera, and root may also configure modules.
const (
	alice = "user:alice"
	bob   = "user:bob"
	carol = "user:carol"
	root  = "user:root"
	eve   = "user:eve"
)

// server is the host of the tests.
type server struct {
	mu      sync.Mutex
	picture []byte
	events  []string
	windows chan busapi.Window
}

func (*server) Get(_ context.Context, p deviceapi.GetParams) (deviceapi.Device, error) {
	return deviceapi.Device{
		ID: p.ID, Connected: true, State: map[string]json.RawMessage{"/state": json.RawMessage(`"PRINTING"`)},
	}, nil
}

func (*server) Jobs(context.Context, deviceapi.JobsParams) (deviceapi.Jobs, error) {
	return deviceapi.Jobs{Current: &deviceapi.Job{ID: "job-1", DisplayName: "part.bgcode"}}, nil
}

func (*server) Command(context.Context, deviceapi.CommandParams) (deviceapi.Result, error) {
	return deviceapi.Result{OK: true}, nil
}

func (s *server) Read(context.Context, storageapi.ReadParams) (storageapi.Chunk, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	return storageapi.Chunk{Data: s.picture, Size: int64(len(s.picture)), EOF: true}, nil
}

func (*server) Check(_ context.Context, p accessapi.CheckParams) (accessapi.Decision, error) {
	if p.ObjectType == "resource_kind" {
		return accessapi.Decision{Allowed: p.Subject == root && p.Action == "configure_resource"}, nil
	}

	may := map[string][]string{
		alice: {"operate mk4", "observe mk4", "observe cam"}, bob: {"observe mk4", "observe cam"}, carol: {"observe mk4"},
		root: {"operate mk4", "observe mk4", "observe cam", "observe mk3"},
	}[p.Subject]

	// The module itself, which a person allowed to operate the printer mk3.
	if p.Subject == "" {
		return accessapi.Decision{Allowed: p.Action == "operate" && p.ObjectID == "mk3"}, nil
	}

	return accessapi.Decision{Allowed: slices.Contains(may, p.Action+" "+p.ObjectID)}, nil
}

func (s *server) Emit(_ context.Context, endpoint, _ string, _ any) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	s.events = append(s.events, endpoint)

	return nil
}

func (s *server) subscribe(ctx context.Context, _ busapi.SubscribeParams, on func(busapi.Window) error) error {
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case window := <-s.windows:
			if err := on(window); err != nil {
				return err
			}
		}
	}
}

// stored says that the camera of mk4 stored a picture now.
func (s *server) stored(t *testing.T) {
	t.Helper()

	data := `{"camera":"cam","printer":"mk4","storage":"pictures","path":"one.jpg"}`

	raw, err := json.Marshal(event.Envelope{
		Type: event.TypeCameraSnapshotCaptured, Time: time.Now(), Data: json.RawMessage(data),
	})
	if err != nil {
		t.Fatal(err)
	}

	s.windows <- busapi.Window{Events: []json.RawMessage{raw}}
}

type rig struct {
	module *module
	serves wirerpc.Methods
	host   *server
}

func red(t *testing.T) []byte {
	t.Helper()

	img := image.NewRGBA(image.Rect(0, 0, 320, 180))
	draw.Draw(img, img.Bounds(), image.NewUniform(color.RGBA{R: 250, A: 255}), image.Point{}, draw.Src)

	var data bytes.Buffer
	if err := jpeg.Encode(&data, img, nil); err != nil {
		t.Fatal(err)
	}

	return data.Bytes()
}

// small is a release of the models in testdata, from a server of its own.
func small(t *testing.T) detector.Release {
	t.Helper()

	files := httptest.NewServer(http.FileServer(http.Dir("testdata")))
	t.Cleanup(files.Close)

	file := func(name string) detector.File {
		data, err := os.ReadFile(filepath.Join("testdata", name))
		if err != nil {
			t.Fatal(err)
		}

		sum := sha256.Sum256(data)

		return detector.File{URL: files.URL + "/" + name, Size: int64(len(data)), SHA256: hex.EncodeToString(sum[:])}
	}

	release := detector.PrintGuard()
	release.Main, release.Screen, release.Verify = file("main.onnx"), file("screen.onnx"), file("verify.onnx")

	return release
}

func newRig(t *testing.T) rig {
	t.Helper()

	return configuredRig(t, wirerpc.Grants{Data: t.TempDir()})
}

func configuredRig(t *testing.T, grants wirerpc.Grants) rig {
	t.Helper()

	host := &server{picture: red(t), windows: make(chan busapi.Window)}
	held := &module{
		devices: host, files: host, access: host, bus: host, subscribe: host.subscribe, release: small(t),
		log: slog.New(slog.DiscardHandler),
	}
	serves := held.methods()

	t.Cleanup(held.stop)

	params, err := json.Marshal(wirerpc.Settings{Config: json.RawMessage(`{"threads":1}`), Grants: &grants})
	if err != nil {
		t.Fatalf("render the settings: %v", err)
	}

	if _, err = serves[wirerpc.MethodConfigure](t.Context(),
		wirerpc.Call{Method: wirerpc.MethodConfigure, Params: params}); err != nil {
		t.Fatalf("the module refused the settings the host sends: %v", err)
	}

	return rig{module: held, serves: serves, host: host}
}

// call makes one routes.serve call and reads the answer back.
func (r rig) call(t *testing.T, request routesapi.Request) routesapi.Response {
	t.Helper()

	params, err := json.Marshal(request)
	if err != nil {
		t.Fatalf("render the request: %v", err)
	}

	raw, err := r.serves[routesapi.MethodServe](context.Background(),
		wirerpc.Call{Method: routesapi.MethodServe, Params: params})
	if err != nil {
		t.Fatalf("%s %s: %v", request.Method, request.Path, err)
	}

	response, ok := raw.(routesapi.Response)
	if !ok {
		t.Fatalf("the module answered %T and not a routesapi.Response", raw)
	}

	if err = response.Validate(); err != nil {
		t.Fatalf("the host would refuse this answer: %v", err)
	}

	if response.Status == 0 {
		response.Status = 200
	}

	return response
}

// as makes one call as a person and decodes the answer into into.
func (r rig) as(t *testing.T, who, method, path, body string, into any) int {
	t.Helper()

	response := r.call(t, routesapi.Request{Method: method, Path: path, Principal: who, Body: []byte(body)})

	if into != nil {
		if err := json.Unmarshal(response.Body, into); err != nil {
			t.Fatalf("%s %s answered %d %s: %v", method, path, response.Status, response.Body, err)
		}
	}

	return response.Status
}

func eventually(t *testing.T, what string, is func() bool) {
	t.Helper()

	for deadline := time.Now().Add(20 * time.Second); time.Now().Before(deadline); time.Sleep(5 * time.Millisecond) {
		if is() {
			return
		}
	}

	t.Fatal("it never happened: " + what)
}

// install downloads the model as an administrator.
func (r rig) install(t *testing.T) {
	t.Helper()

	if status := r.as(t, root, http.MethodPost, "/detector/download", "", nil); status != http.StatusAccepted {
		t.Fatalf("the download answered %d", status)
	}

	eventually(t, "the model is there", func() bool {
		var d routes.Detector
		r.as(t, bob, http.MethodGet, "/detector", "", &d)

		return d.Phase == detector.Ready
	})
}

// The way of a failed print through the whole module: the model is
// downloaded, three pictures arrive, people see the alert as far as they may,
// and one of them says the print is fine.
func TestAFailedPrintReachesThePeopleWhoMaySeeIt(t *testing.T) {
	t.Parallel()

	r := newRig(t)
	r.install(t)

	var p routes.Printer

	for i := range 3 {
		r.host.stored(t)
		eventually(t, "picture "+strconv.Itoa(i)+" is looked at", func() bool {
			r.as(t, bob, http.MethodGet, "/printers/mk4", "", &p)

			return len(p.Readings) == i+1
		})
	}

	eventually(t, "the alert", func() bool {
		r.as(t, bob, http.MethodGet, "/printers/mk4", "", &p)

		return len(p.Alerts) == 1
	})

	if p.MayChange || p.JobName != "part.bgcode" || p.Pictured.IsZero() || p.Readings[2].Score < 0.9 || !p.Enabled {
		t.Errorf("bob reads %+v", p)
	}

	alert := "/printers/mk4/alerts/" + p.Alerts[0].ID
	reading := "/printers/mk4/readings/" + p.Readings[2].ID + "/picture"

	for path, kind := range map[string]string{alert + "/pictures/2": "image/jpeg", reading: "image/jpeg"} {
		seen := r.call(t, routesapi.Request{Method: http.MethodGet, Path: path, Principal: bob})
		if seen.Status != http.StatusOK || !slices.Contains(seen.Headers["Content-Type"], kind) ||
			!bytes.HasPrefix(seen.Body, []byte{0xff, 0xd8}) {
			t.Errorf("%s answers bob %d %v", path, seen.Status, seen.Headers)
		}

		// carol may see the printer and not its camera, and eve sees nothing.
		for _, who := range []string{carol, eve} {
			if status := r.as(t, who, http.MethodGet, path, "", nil); status != http.StatusNotFound {
				t.Errorf("%s answers %s %d", path, who, status)
			}
		}
	}

	var standing routes.Standing

	r.as(t, bob, http.MethodGet, "/alerts", "", &standing)

	if len(standing.Items) != 1 || standing.Items[0].Printer != "mk4" {
		t.Errorf("bob's fleet shows %+v", standing)
	}

	if r.as(t, eve, http.MethodGet, "/alerts", "", &standing); len(standing.Items) != 0 {
		t.Errorf("eve's fleet shows %+v", standing)
	}

	if status := r.as(t, bob, http.MethodPost, alert+"/dismiss", "", nil); status != http.StatusForbidden {
		t.Errorf("bob may not operate the printer, and dismissing answered %d", status)
	}

	if status := r.as(t, alice, http.MethodPost, alert+"/dismiss", "", &p); status != http.StatusOK ||
		p.Alerts[0].End != store.Dismissed {
		t.Errorf("alice dismissed it: %d %+v", status, p.Alerts)
	}
}

func TestWhoMayChangeWhat(t *testing.T) {
	t.Parallel()

	r := newRig(t)
	choices := `{"enabled":false,"sensitivity":"high"}`

	for _, c := range []struct {
		who, method, path, body string
		want                    int
	}{
		{eve, http.MethodGet, "/printers/mk4", "", http.StatusNotFound},
		{eve, http.MethodPut, "/printers/mk4", choices, http.StatusNotFound},
		{bob, http.MethodPut, "/printers/mk4", choices, http.StatusForbidden},
		{alice, http.MethodPut, "/printers/mk4", choices, http.StatusOK},
		{alice, http.MethodPut, "/printers/mk4", `{"enabled":true,"sensitivity":"most"}`, http.StatusUnprocessableEntity},
		{alice, http.MethodPut, "/printers/mk4", `{"enabled":true,"sensitivity":"low","pause":true}`, http.StatusUnprocessableEntity},
		{alice, http.MethodPut, "/printers/mk4", "", http.StatusUnprocessableEntity},
		{alice, http.MethodPost, "/printers/mk4/alerts/none/dismiss", "", http.StatusNotFound},
		{alice, http.MethodPost, "/detector/download", "", http.StatusForbidden},
		{alice, http.MethodDelete, "/detector", "", http.StatusForbidden},
		{root, http.MethodDelete, "/detector", "", http.StatusOK},
		{"", http.MethodGet, "/detector", "", http.StatusForbidden},
		{bob, http.MethodGet, "/printers/mk4/alerts/none/pictures/first", "", http.StatusUnprocessableEntity},
	} {
		if status := r.as(t, c.who, c.method, c.path, c.body, nil); status != c.want {
			t.Errorf("%s %s as %q answers %d and not %d", c.method, c.path, c.who, status, c.want)
		}
	}

	var p routes.Printer
	if r.as(
		t,
		bob,
		http.MethodGet,
		"/printers/mk4",
		"",
		&p,
	); p.Enabled || p.Sensitivity != store.High ||
		p.Threshold != 0.7 {
		t.Errorf("the printer is %+v", p)
	}
}

func TestThePageLearnsWhetherTheModuleMayPause(t *testing.T) {
	t.Parallel()

	r := newRig(t)

	for printer, want := range map[string]bool{"mk3": true, "mk4": false} {
		var p routes.Printer
		if status := r.as(
			t,
			root,
			http.MethodGet,
			"/printers/"+printer,
			"",
			&p,
		); status != http.StatusOK ||
			p.Pauses != want {
			t.Errorf("%s: %d, pauses %v", printer, status, p.Pauses)
		}
	}
}

func TestWithoutAFolderTheModuleSaysWhy(t *testing.T) {
	t.Parallel()

	r := configuredRig(t, wirerpc.Grants{})

	var refused struct {
		Code   string `json:"code"`
		Detail string `json:"detail"`
	}

	status := r.as(t, root, http.MethodGet, "/detector", "", &refused)
	if status != http.StatusConflict || refused.Code != routes.NoData.Name ||
		!strings.Contains(refused.Detail, "approve") {
		t.Fatalf("%d %+v", status, refused)
	}
}
