package jobs_test

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"reflect"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/prusa3d/threemf/threemf"

	"github.com/prusa3d/prusa-connect/sdk/accessapi"
	"github.com/prusa3d/prusa-connect/sdk/storageapi"

	"github.com/prusa3d/server-slicing/internal/catalog"
	"github.com/prusa3d/server-slicing/internal/fixture"
	"github.com/prusa3d/server-slicing/internal/install"
	"github.com/prusa3d/server-slicing/internal/jobs"
	"github.com/prusa3d/server-slicing/internal/project"
	"github.com/prusa3d/server-slicing/internal/runner"
	"github.com/prusa3d/server-slicing/internal/settings"
)

const (
	alice = "user:alice"
	bob   = "user:bob"
)

// shelf is one storage held in memory, and the people who may read and write
// it. The module itself is the empty subject.
type shelf struct {
	mu    sync.Mutex
	files map[string][]byte
	// may is each subject's actions on the storages.
	may    map[string][]string
	writes int
	// hold is called with the number of each write once its bytes are there,
	// and before the writer knows.
	hold func(write int)
}

func (s *shelf) setHold(hold func(write int)) {
	s.mu.Lock()
	defer s.mu.Unlock()

	s.hold = hold
}

func (s *shelf) written() int {
	s.mu.Lock()
	defer s.mu.Unlock()

	return s.writes
}

func newShelf() *shelf {
	return &shelf{
		files: map[string][]byte{},
		may: map[string][]string{
			alice: {"read_storage", "write_storage"},
			bob:   {"read_storage"},
			"":    {"read_storage", "write_storage"},
		},
	}
}

func (s *shelf) allowed(subject, action string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()

	return slices.Contains(s.may[subject], action)
}

func (s *shelf) set(subject string, actions ...string) {
	s.mu.Lock()
	defer s.mu.Unlock()

	s.may[subject] = actions
}

func (s *shelf) put(name string, data []byte) {
	s.mu.Lock()
	defer s.mu.Unlock()

	s.files["shelf/"+name] = data
}

func (s *shelf) get(name string) ([]byte, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()

	data, ok := s.files["shelf/"+name]

	return data, ok
}

func (s *shelf) Stat(_ context.Context, p storageapi.StatParams) (storageapi.FileInfo, error) {
	if !s.allowed(p.Principal, "read_storage") {
		return storageapi.FileInfo{}, storageapi.ErrDenied
	}

	data, ok := s.get(p.Path)
	if !ok || p.Storage != "shelf" {
		return storageapi.FileInfo{}, storageapi.ErrNoFile
	}

	return storageapi.FileInfo{Path: p.Path, Size: int64(len(data))}, nil
}

func (s *shelf) Read(_ context.Context, p storageapi.ReadParams) (storageapi.Chunk, error) {
	if !s.allowed(p.Principal, "read_storage") {
		return storageapi.Chunk{}, storageapi.ErrDenied
	}

	data, ok := s.get(p.Path)
	if !ok {
		return storageapi.Chunk{}, storageapi.ErrNoFile
	}

	end := min(int64(len(data)), p.Offset+int64(p.Length))

	return storageapi.Chunk{Data: data[p.Offset:end], Size: int64(len(data)), EOF: end == int64(len(data))}, nil
}

func (s *shelf) Write(_ context.Context, p storageapi.WriteParams, body io.Reader) (storageapi.Written, error) {
	if !s.allowed(p.Principal, "write_storage") {
		return storageapi.Written{}, storageapi.ErrDenied
	}

	data, err := io.ReadAll(body)
	if err != nil {
		return storageapi.Written{}, err
	}

	s.put(p.Path, data)

	s.mu.Lock()
	s.writes++
	hold, write := s.hold, s.writes
	s.mu.Unlock()

	if hold != nil {
		hold(write)
	}

	sum := sha256.Sum256(data)

	return storageapi.Written{Path: p.Path, Size: int64(len(data)), SHA256: hex.EncodeToString(sum[:])}, nil
}

// Check answers for the storages from the same table. Only the storage kind
// is asked about.
func (s *shelf) Check(_ context.Context, p accessapi.CheckParams) (accessapi.Decision, error) {
	if p.ObjectType != "resource_kind" || p.ObjectID != "storage" {
		return accessapi.Decision{}, accessapi.ErrInvalidQuestion
	}

	return accessapi.Decision{Allowed: s.allowed(p.Subject, p.Action)}, nil
}

// slicers is a fixed list of installed slicers, all the stand-in.
type slicers struct {
	list []install.Slicer
	pin  string
}

func (s slicers) Installed() []install.Slicer { return s.list }
func (s slicers) Pinned() string              { return s.pin }
func (s slicers) Acquire(string) func()       { return func() {} }

func stand(t *testing.T, versions ...string) slicers {
	t.Helper()

	if runtime.GOOS == "windows" {
		t.Skip("the stand-in slicer is a shell script")
	}

	binary, err := filepath.Abs("../../testdata/fake-slicer.sh")
	if err != nil {
		t.Fatal(err)
	}

	out := slicers{}

	for _, version := range versions {
		parsed, parseErr := catalog.ParseVersion(version)
		if parseErr != nil {
			t.Fatal(parseErr)
		}

		out.list = append(out.list, install.Slicer{Version: parsed, Channel: catalog.Stable, Binary: binary})
	}

	return out
}

// threeMF is a project of two cubes on bed 0, saved by PrusaSlicer 2.9.6,
// whose stored entry tells the stand-in slicer what to do.
func threeMF(t *testing.T, mode string) []byte {
	t.Helper()

	data, err := fixture.Project{
		At: [][2]float64{{100, 100}, {130, 100}}, Settings: fixture.Bed200, Mode: mode,
	}.Bytes()
	if err != nil {
		t.Fatal(err)
	}

	return data
}

type world struct {
	shelf   *shelf
	manager *jobs.Manager
	dir     string
	deps    jobs.Deps
	limits  jobs.Limits
}

func TestAnSTLJobUsesItsSavedProfile(t *testing.T) {
	t.Parallel()

	const mesh = "solid test\nendsolid test\n"
	const profile = "filament_type = PETG\n"
	installed := stand(t, "3.0.0", "2.9.6")
	installed.pin = "3.0.0"
	w := setUp(t, jobs.Deps{
		Slicers:     installed,
		STLProfiles: map[string]string{"core-one-petg": profile},
		Run: func(_ context.Context, spec runner.Spec, _ runner.Progress) (runner.Result, error) {
			input, err := os.ReadFile(spec.Input)
			if err != nil || filepath.Ext(spec.Input) != ".stl" || string(input) != mesh {
				return runner.Result{}, fmt.Errorf("the runner received the wrong STL: %q, %w", spec.Input, err)
			}
			config, err := os.ReadFile(spec.Config)
			if err != nil || string(config) != profile {
				return runner.Result{}, fmt.Errorf("the runner received the wrong profile: %w", err)
			}

			out := filepath.Join(filepath.Dir(spec.Config), "result.gcode")
			data := []byte("; generated by PrusaSlicer\nG28\n")
			err = os.WriteFile(out, data, 0o600)

			return runner.Result{Output: out, Size: int64(len(data)), Format: runner.Text}, err
		},
	})
	w.shelf.put("models/box.STL", []byte(mesh))
	stored := jobs.Request{By: alice, Source: jobs.Source{Storage: "shelf", Path: "models/box.STL"}}
	if _, err := w.manager.Submit(t.Context(), stored); err == nil {
		t.Fatal("an STL without a saved profile was accepted")
	}
	stored.Profile = "core-one-petg"
	stored.Selection.Bed = 1
	if _, err := w.manager.Submit(t.Context(), stored); err == nil {
		t.Fatal("an STL with a bed selection was accepted")
	}
	stored.Selection.Bed = 0

	w.manager.Start(t.Context())
	for _, req := range []jobs.Request{
		stored,
		{By: alice, Source: jobs.Source{Upload: "upload.stl"}, Upload: []byte(mesh),
			Output: jobs.Target{Storage: "shelf"}, Profile: "core-one-petg"},
	} {
		queued, err := w.manager.Submit(t.Context(), req)
		if err != nil {
			t.Fatal(err)
		}
		done := w.wait(t, queued.ID)
		if done.State != jobs.Done || done.Profile != req.Profile || done.Slicer != "2.9.6" ||
			!strings.HasSuffix(done.Result.Path, "-core-one-petg.gcode") {
			t.Fatalf("the STL job ended as %+v", done)
		}
	}
}

func TestAnSTLJobWritesItsSettingsOverTheProfile(t *testing.T) {
	t.Parallel()

	const profile = "layer_height = 0.15\nfill_density = 20%\nfilament_type = PETG\n"
	layer, infill := 0.28, 10
	configs := make(chan string, 1)
	w := setUp(t, jobs.Deps{
		Slicers:     stand(t, "2.9.6"),
		STLProfiles: map[string]string{"petg": profile},
		Run: func(_ context.Context, spec runner.Spec, _ runner.Progress) (runner.Result, error) {
			config, err := os.ReadFile(spec.Config)
			if err != nil {
				return runner.Result{}, err
			}
			configs <- string(config)

			out := filepath.Join(filepath.Dir(spec.Config), "result.gcode")
			data := []byte("; generated by PrusaSlicer\nG28\n")
			err = os.WriteFile(out, data, 0o600)

			return runner.Result{Output: out, Size: int64(len(data)), Format: runner.Text}, err
		},
	})
	w.shelf.put("box.stl", []byte("solid test\nendsolid test\n"))
	w.shelf.put("box.3mf", threeMF(t, "binary"))

	tooThick := 0.9
	for name, refused := range map[string]jobs.Request{
		"settings outside their bounds": {By: alice, Source: jobs.Source{Storage: "shelf", Path: "box.stl"},
			Profile: "petg", Settings: &settings.PrintSettings{LayerHeightMM: &tooThick}},
		"settings for a 3MF project": {By: alice, Source: jobs.Source{Storage: "shelf", Path: "box.3mf"},
			Settings: &settings.PrintSettings{InfillPercent: &infill}},
	} {
		_, err := w.manager.Submit(t.Context(), refused)
		var refusal *jobs.RefusalError
		if !errors.As(err, &refusal) || refusal.Code != jobs.CodeInvalid {
			t.Errorf("%s: Submit answered %v, want %s", name, err, jobs.CodeInvalid)
		}
	}

	w.manager.Start(t.Context())
	asked := &settings.PrintSettings{LayerHeightMM: &layer, InfillPercent: &infill, Supports: settings.SupportsOff}
	queued, err := w.manager.Submit(t.Context(), jobs.Request{
		By: alice, Source: jobs.Source{Storage: "shelf", Path: "box.stl"}, Profile: "petg", Settings: asked,
	})
	if err != nil {
		t.Fatal(err)
	}
	done := w.wait(t, queued.ID)
	if done.State != jobs.Done || !reflect.DeepEqual(done.Settings, asked) {
		t.Fatalf("the job ended as %+v", done)
	}

	want := "layer_height = 0.28\nfill_density = 10%\nfilament_type = PETG\n" +
		"support_material = 0\nsupport_material_buildplate_only = 0\n"
	if got := <-configs; got != want {
		t.Fatalf("the slicer read the profile\n%s\nwant\n%s", got, want)
	}
}

func TestAnSTLJobRequiresPrusaSlicer2(t *testing.T) {
	t.Parallel()

	for _, tc := range []struct {
		name      string
		installed []string
		requested string
	}{
		{name: "only 3.x installed", installed: []string{"3.0.0-alpha11"}},
		{name: "explicitly requested 3.x", installed: []string{"3.0.0", "2.9.6"}, requested: "3.0.0"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()

			w := setUp(t, jobs.Deps{
				Slicers:     stand(t, tc.installed...),
				STLProfiles: map[string]string{"petg": "filament_type = PETG\n"},
			})
			w.shelf.put("cube.stl", []byte("solid test\nendsolid test\n"))

			_, err := w.manager.Submit(t.Context(), jobs.Request{
				By: alice, Source: jobs.Source{Storage: "shelf", Path: "cube.stl"},
				Profile: "petg", Slicer: tc.requested,
			})
			var refusal *jobs.RefusalError
			if !errors.As(err, &refusal) || refusal.Code != jobs.CodeNoSlicer ||
				!strings.Contains(err.Error(), "PrusaSlicer 2.x") {
				t.Fatalf("wanted a PrusaSlicer 2.x refusal, got %v", err)
			}
		})
	}
}

func setUp(t *testing.T, deps jobs.Deps) *world {
	t.Helper()

	held := newShelf()
	deps.Files, deps.Access = held, held

	if deps.Slicers == nil {
		deps.Slicers = stand(t, "2.9.6")
	}

	if deps.Preparer == nil {
		deps.Preparer = project.ThreeMF{}
	}

	if deps.Run == nil {
		deps.Run = runner.Run
	}

	limits := jobs.Limits{Workers: 1, MaxQueued: 4, Keep: 50, Timeout: 20 * time.Second, MaxInputBytes: 1 << 20}
	dir := t.TempDir()

	manager, err := jobs.New(dir, deps, limits)
	if err != nil {
		t.Fatal(err)
	}

	t.Cleanup(manager.Stop)

	return &world{shelf: held, manager: manager, dir: dir, deps: deps, limits: limits}
}

// stockTwo puts two projects on the shelf, and lets bob write there too.
func (w *world) stockTwo(t *testing.T) {
	t.Helper()

	w.shelf.put("arm.3mf", threeMF(t, "binary"))
	w.shelf.put("leg.3mf", threeMF(t, "binary"))
	w.shelf.set(bob, "read_storage", "write_storage")
}

// slice asks for a job that writes over whatever is at output.
func (w *world) slice(t *testing.T, by, source, output string) string {
	t.Helper()

	job, err := w.manager.Submit(t.Context(), jobs.Request{
		By: by, Source: jobs.Source{Storage: "shelf", Path: source},
		Output: jobs.Target{Storage: "shelf", Path: output}, Overwrite: true,
	})
	if err != nil {
		t.Fatal(err)
	}

	return job.ID
}

// reopen starts the module again with the bounds of the world as they are now.
func (w *world) reopen(t *testing.T) {
	t.Helper()

	w.manager.Stop()

	manager, err := jobs.New(w.dir, w.deps, w.limits)
	if err != nil {
		t.Fatal(err)
	}

	t.Cleanup(manager.Stop)
	w.manager = manager
}

// wait returns the job once it reaches a final state.
func (w *world) wait(t *testing.T, id string) jobs.Job {
	t.Helper()

	deadline := time.Now().Add(30 * time.Second)

	for time.Now().Before(deadline) {
		job, ok := w.manager.Get(id)
		if !ok {
			t.Fatalf("the job %s is gone", id)
		}

		if job.State.Final() {
			return job
		}

		time.Sleep(20 * time.Millisecond)
	}

	t.Fatalf("the job %s did not end", id)

	return jobs.Job{}
}

func TestAJobSlicesAProjectIntoTheStorage(t *testing.T) {
	t.Parallel()

	w := setUp(t, jobs.Deps{})
	w.shelf.put("models/part.3mf", threeMF(t, "binary"))
	w.manager.Start(t.Context())

	job, err := w.manager.Submit(t.Context(), jobs.Request{
		By: alice, Source: jobs.Source{Storage: "shelf", Path: "models/part.3mf"},
	})
	if err != nil {
		t.Fatal(err)
	}

	if job.State != jobs.Queued || job.Output.Path != "models/part" {
		t.Fatalf("the job was taken as %+v", job)
	}

	done := w.wait(t, job.ID)
	if done.State != jobs.Done || done.Result == nil {
		t.Fatalf("the job ended as %+v %+v", done, done.Error)
	}

	want := jobs.OutputPath(jobs.Target{Storage: "shelf", Path: "models/part"}, runner.Binary)
	if done.Result.Path != want || done.Result.Format != runner.Binary ||
		done.Result.Slicer != "2.9.6" {
		t.Fatalf("the result is %+v", done.Result)
	}

	written, ok := w.shelf.get(want)
	if !ok || !bytes.HasPrefix(written, []byte("GCDE")) {
		t.Fatal("the G-code is not in the storage")
	}

	// The module remembers the job across a restart. Stop waits for the
	// worker, which writes the record after it records the end in memory.
	w.manager.Stop()

	reopened, err := jobs.New(w.dir, w.deps, w.limits)
	if err != nil {
		t.Fatal(err)
	}

	if again, found := reopened.Get(job.ID); !found || again.State != jobs.Done {
		t.Fatalf("after a restart the job reads as %+v", again)
	}
}

func TestAFileThatExistsIsKeptUnlessTheJobOverwritesIt(t *testing.T) {
	t.Parallel()

	w := setUp(t, jobs.Deps{})
	w.shelf.put("part.3mf", threeMF(t, "text"))
	existing := jobs.OutputPath(jobs.Target{Storage: "shelf", Path: "part"}, runner.Text)
	w.shelf.put(existing, []byte("old"))
	w.manager.Start(t.Context())

	for _, overwrite := range []bool{false, true} {
		job, err := w.manager.Submit(t.Context(), jobs.Request{
			By: alice, Source: jobs.Source{Storage: "shelf", Path: "part.3mf"}, Overwrite: overwrite,
		})
		if err != nil {
			t.Fatal(err)
		}

		done := w.wait(t, job.ID)
		kept, _ := w.shelf.get(existing)

		if !overwrite && (done.Error == nil || done.Error.Code != jobs.CodeOutputExists || string(kept) != "old") {
			t.Fatalf("without overwrite the job ended as %+v and the file holds %q", done.Error, kept)
		}

		if want := (jobs.File{Storage: "shelf", Path: existing}); !overwrite &&
			(done.Error.Existing == nil || *done.Error.Existing != want) {
			t.Fatalf("without overwrite the job names %+v as the existing file, want %+v", done.Error.Existing, want)
		}

		if overwrite && (done.State != jobs.Done || string(kept) == "old") {
			t.Fatalf("with overwrite the job ended as %+v", done.Error)
		}
	}
}

// A person checked when the job was taken, who lost the right to write before
// it finished, gets a failed job and no file.
func TestAPersonWhoLostTheirWriteGetsNoFile(t *testing.T) {
	t.Parallel()

	w := setUp(t, jobs.Deps{})
	w.shelf.put("part.3mf", threeMF(t, "binary"))

	job, err := w.manager.Submit(
		t.Context(),
		jobs.Request{By: alice, Source: jobs.Source{Storage: "shelf", Path: "part.3mf"}},
	)
	if err != nil {
		t.Fatal(err)
	}

	w.shelf.set(alice, "read_storage")
	w.manager.Start(t.Context())

	done := w.wait(t, job.ID)
	if done.Error == nil || done.Error.Code != jobs.CodeOutputDenied {
		t.Fatalf("the job ended as %+v", done.Error)
	}

	if _, ok := w.shelf.get(jobs.OutputPath(jobs.Target{Storage: "shelf", Path: "part"}, runner.Binary)); ok {
		t.Fatal("a file was written for a person who may not write")
	}
}

func TestARequestTheModuleCannotTakeIsRefused(t *testing.T) {
	t.Parallel()

	w := setUp(t, jobs.Deps{})
	w.shelf.put("part.3mf", threeMF(t, "binary"))
	w.shelf.put("part.stl", []byte("solid"))
	w.shelf.put("part.obj", []byte("model"))

	cases := map[string]struct {
		request jobs.Request
		want    jobs.Code
	}{
		"a file that is not there": {
			jobs.Request{By: alice, Source: jobs.Source{Storage: "shelf", Path: "nope.3mf"}},
			jobs.CodeSourceNotFound,
		},
		"an unsupported model format": {
			jobs.Request{By: alice, Source: jobs.Source{Storage: "shelf", Path: "part.obj"}},
			jobs.CodeNotAProject,
		},
		"an STL with no configured profile": {
			jobs.Request{By: alice, Source: jobs.Source{Storage: "shelf", Path: "part.stl"}},
			jobs.CodeInvalid,
		},
		"a person who may not write": {
			jobs.Request{By: bob, Source: jobs.Source{Storage: "shelf", Path: "part.3mf"}},
			jobs.CodeOutputDenied,
		},
		"a person who may not read": {
			jobs.Request{By: "user:carol", Source: jobs.Source{Storage: "shelf", Path: "part.3mf"}},
			jobs.CodeSourceDenied,
		},
		"a bed past the last one": {
			jobs.Request{
				By:        alice,
				Source:    jobs.Source{Storage: "shelf", Path: "part.3mf"},
				Selection: project.Selection{Bed: 9},
			},
			jobs.CodeInvalid,
		},
		"a version that is not installed": {
			jobs.Request{By: alice, Source: jobs.Source{Storage: "shelf", Path: "part.3mf"}, Slicer: "2.8.0"},
			jobs.CodeNoSlicer,
		},
		"an output that climbs": {
			jobs.Request{
				By:     alice,
				Source: jobs.Source{Storage: "shelf", Path: "part.3mf"},
				Output: jobs.Target{Path: "../out"},
			},
			jobs.CodeInvalid,
		},
		"a format that is not one": {
			jobs.Request{By: alice, Source: jobs.Source{Storage: "shelf", Path: "part.3mf"}, Format: "stl"},
			jobs.CodeInvalid,
		},
		"a model with no path": {
			jobs.Request{
				By:     alice,
				Source: jobs.Source{Storage: "shelf", Path: "part.3mf"},
				Models: []jobs.File{{Storage: "shelf"}},
			},
			jobs.CodeInvalid,
		},
		"more models than a plate holds": {
			jobs.Request{
				By:     alice,
				Source: jobs.Source{Storage: "shelf", Path: "part.3mf"},
				Models: make([]jobs.File, jobs.MaxModels+1),
			},
			jobs.CodeInvalid,
		},
		"a model with a path past the limit": {
			jobs.Request{
				By:     alice,
				Source: jobs.Source{Storage: "shelf", Path: "part.3mf"},
				Models: []jobs.File{{Storage: "shelf", Path: strings.Repeat("a", 2000)}},
			},
			jobs.CodeInvalid,
		},
		"an upload with no storage": {
			jobs.Request{By: alice, Source: jobs.Source{Upload: "part.3mf"}, Upload: []byte("x")},
			jobs.CodeInvalid,
		},
	}

	for name, held := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			_, err := w.manager.Submit(t.Context(), held.request)

			var refusal *jobs.RefusalError
			if !errors.As(err, &refusal) || refusal.Code != held.want {
				t.Fatalf("answered %v, want %s", err, held.want)
			}
		})
	}

	if listed, total := w.manager.List("", true, jobs.Filter{}, 0); total != 0 || len(listed) != 0 {
		t.Fatalf("a refused request left %d jobs", total)
	}
}

func TestNoSlicerInstalledIsRefused(t *testing.T) {
	t.Parallel()

	w := setUp(t, jobs.Deps{Slicers: slicers{}})
	w.shelf.put("part.3mf", threeMF(t, "binary"))

	_, err := w.manager.Submit(
		t.Context(),
		jobs.Request{By: alice, Source: jobs.Source{Storage: "shelf", Path: "part.3mf"}},
	)

	var refusal *jobs.RefusalError
	if !errors.As(err, &refusal) || refusal.Code != jobs.CodeNoSlicer {
		t.Fatalf("answered %v", err)
	}
}

// savedBy is a preparer that slices the file as it is and says which
// PrusaSlicer saved it.
type savedBy string

func (s savedBy) Prepare(_ context.Context, src, _ string, _ project.Selection) (project.Prepared, error) {
	name, version, _ := strings.Cut(string(s), "-")

	return project.Prepared{Path: src, Project: &threemf.Project{
		Producer: threemf.Producer{Application: string(s), Name: name, Version: version},
	}}, nil
}

// A project saved by PrusaSlicer 3 is not sliced by PrusaSlicer 2.
func TestAProjectOfANewerSlicerFails(t *testing.T) {
	t.Parallel()

	w := setUp(t, jobs.Deps{Preparer: savedBy("PrusaSlicer-3.0.0-alpha12")})
	w.shelf.put("part.3mf", threeMF(t, "binary"))
	w.manager.Start(t.Context())

	job, err := w.manager.Submit(
		t.Context(),
		jobs.Request{By: alice, Source: jobs.Source{Storage: "shelf", Path: "part.3mf"}},
	)
	if err != nil {
		t.Fatal(err)
	}

	done := w.wait(t, job.ID)
	if done.Error == nil || done.Error.Code != jobs.CodeNoSlicer || !strings.Contains(done.Error.Message, "3") {
		t.Fatalf("the job ended as %+v", done.Error)
	}
}

// A project OrcaSlicer saved fails before any slicer runs, and says which
// program saved it.
func TestAProjectOfAnotherSlicerFails(t *testing.T) {
	t.Parallel()

	data, err := fixture.Project{
		At: [][2]float64{{100, 100}}, Application: "OrcaSlicer-2.3.0", Mode: "binary",
	}.Bytes()
	if err != nil {
		t.Fatal(err)
	}

	w := setUp(t, jobs.Deps{})
	w.shelf.put("orca.3mf", data)
	w.manager.Start(t.Context())

	job, err := w.manager.Submit(
		t.Context(),
		jobs.Request{By: alice, Source: jobs.Source{Storage: "shelf", Path: "orca.3mf"}},
	)
	if err != nil {
		t.Fatal(err)
	}

	done := w.wait(t, job.ID)
	if done.Error == nil || done.Error.Code != jobs.CodeNotPrusaSlicer ||
		done.Error.Message != "this project was saved by OrcaSlicer 2.3.0, and only PrusaSlicer projects can be sliced" {
		t.Fatalf("the job ended as %+v", done.Error)
	}
}

// A project with a post-processing script fails before any slicer runs, and
// says why.
func TestAProjectWithAScriptNeverReachesTheSlicer(t *testing.T) {
	t.Parallel()

	data, err := fixture.Project{
		At:       [][2]float64{{100, 100}},
		Settings: append(append([]string{}, fixture.Bed200...), "post_process = /usr/bin/touch /tmp/owned"),
		Mode:     "binary",
	}.Bytes()
	if err != nil {
		t.Fatal(err)
	}

	var (
		mu   sync.Mutex
		runs int
	)

	w := setUp(t, jobs.Deps{
		Run: func(ctx context.Context, spec runner.Spec, progress runner.Progress) (runner.Result, error) {
			mu.Lock()
			runs++
			mu.Unlock()

			return runner.Run(ctx, spec, progress)
		},
	})
	w.shelf.put("scripted.3mf", data)
	w.manager.Start(t.Context())

	job, err := w.manager.Submit(
		t.Context(),
		jobs.Request{By: alice, Source: jobs.Source{Storage: "shelf", Path: "scripted.3mf"}},
	)
	if err != nil {
		t.Fatal(err)
	}

	done := w.wait(t, job.ID)
	if done.Error == nil || done.Error.Code != jobs.CodeNotAProject ||
		!strings.Contains(done.Error.Message, "post-processing script") {
		t.Fatalf("the job ended as %+v", done.Error)
	}

	mu.Lock()
	defer mu.Unlock()

	if runs != 0 || w.shelf.writes != 0 {
		t.Fatalf("the slicer ran %d times and the storage took %d files", runs, w.shelf.writes)
	}
}

func TestASlicerThatWritesNothingFailsTheJobWithItsLog(t *testing.T) {
	t.Parallel()

	w := setUp(t, jobs.Deps{})
	w.shelf.put("part.3mf", threeMF(t, "nothing"))
	w.manager.Start(t.Context())

	job, err := w.manager.Submit(
		t.Context(),
		jobs.Request{By: alice, Source: jobs.Source{Storage: "shelf", Path: "part.3mf"}},
	)
	if err != nil {
		t.Fatal(err)
	}

	done := w.wait(t, job.ID)
	if done.Error == nil || done.Error.Code != jobs.CodeNothingToPrint || len(done.Error.Log) == 0 {
		t.Fatalf("the job ended as %+v", done.Error)
	}

	if w.shelf.writes != 0 {
		t.Fatal("a job that sliced nothing wrote a file")
	}
}

// An uploaded project is sliced like one in a storage, into the storage the
// request names.
func TestAnUploadedProjectIsSliced(t *testing.T) {
	t.Parallel()

	w := setUp(t, jobs.Deps{})
	w.manager.Start(t.Context())

	job, err := w.manager.Submit(t.Context(), jobs.Request{
		By: alice, Source: jobs.Source{Upload: "bracket.3mf"}, Upload: threeMF(t, "text"),
		Output: jobs.Target{Storage: "shelf", Path: "sliced/bracket"},
	})
	if err != nil {
		t.Fatal(err)
	}

	done := w.wait(t, job.ID)
	if done.State != jobs.Done || done.Result.Path != jobs.OutputPath(
		jobs.Target{Storage: "shelf", Path: "sliced/bracket"}, runner.Text) {
		t.Fatalf("the job ended as %+v %+v", done.Error, done.Result)
	}
}

// blockingRun stands in for a slicer that runs until it is stopped.
func blockingRun(started chan<- struct{}) jobs.RunFunc {
	return func(ctx context.Context, _ runner.Spec, _ runner.Progress) (runner.Result, error) {
		started <- struct{}{}
		<-ctx.Done()

		return runner.Result{}, ctx.Err()
	}
}

func TestAJobIsCanceledWhetherItWaitsOrRuns(t *testing.T) {
	t.Parallel()

	started := make(chan struct{}, 4)
	w := setUp(t, jobs.Deps{Run: blockingRun(started)})
	w.shelf.put("part.3mf", threeMF(t, "binary"))
	w.manager.Start(t.Context())

	request := jobs.Request{By: alice, Source: jobs.Source{Storage: "shelf", Path: "part.3mf"}}

	running, err := w.manager.Submit(t.Context(), request)
	if err != nil {
		t.Fatal(err)
	}

	<-started

	waiting, err := w.manager.Submit(t.Context(), request)
	if err != nil {
		t.Fatal(err)
	}

	// Another person cannot cancel it, and it reads as not there.
	if _, err = w.manager.Cancel(running.ID, bob, false); err == nil {
		t.Fatal("another person canceled the job")
	}

	if canceled, cancelErr := w.manager.Cancel(
		waiting.ID,
		alice,
		false,
	); cancelErr != nil ||
		canceled.State != jobs.Canceled {
		t.Fatalf("the waiting job answered %+v, %v", canceled, cancelErr)
	}

	if _, err = w.manager.Cancel(running.ID, alice, false); err != nil {
		t.Fatal(err)
	}

	if done := w.wait(t, running.ID); done.State != jobs.Canceled {
		t.Fatalf("the running job ended as %s %+v", done.State, done.Error)
	}

	if _, err = w.manager.Cancel(running.ID, alice, false); err == nil {
		t.Fatal("a finished job was canceled again")
	}
}

// A job that was running when the module stopped is failed when it starts
// again, rather than left running for ever.
func TestAJobRunningAtAStopIsFailed(t *testing.T) {
	t.Parallel()

	started := make(chan struct{}, 1)
	w := setUp(t, jobs.Deps{Run: blockingRun(started)})
	w.shelf.put("part.3mf", threeMF(t, "binary"))
	w.manager.Start(t.Context())

	job, err := w.manager.Submit(
		t.Context(),
		jobs.Request{By: alice, Source: jobs.Source{Storage: "shelf", Path: "part.3mf"}},
	)
	if err != nil {
		t.Fatal(err)
	}

	<-started
	w.manager.Stop()

	stopped, _ := w.manager.Get(job.ID)
	if stopped.State != jobs.Failed || stopped.Error.Code != jobs.CodeInterrupted {
		t.Fatalf("the stopped job reads as %s %+v", stopped.State, stopped.Error)
	}
}

func TestAFullQueueRefusesTheNextJob(t *testing.T) {
	t.Parallel()

	w := setUp(t, jobs.Deps{})
	w.shelf.put("part.3mf", threeMF(t, "binary"))

	request := jobs.Request{By: alice, Source: jobs.Source{Storage: "shelf", Path: "part.3mf"}}

	for range w.limits.MaxQueued {
		if _, err := w.manager.Submit(t.Context(), request); err != nil {
			t.Fatal(err)
		}
	}

	_, err := w.manager.Submit(t.Context(), request)

	var refusal *jobs.RefusalError
	if !errors.As(err, &refusal) || refusal.Code != jobs.CodeQueueFull {
		t.Fatalf("the job over the queue answered %v", err)
	}
}

// A person sees their own jobs, and the count is of those alone.
func TestAPersonListsTheirOwnJobs(t *testing.T) {
	t.Parallel()

	w := setUp(t, jobs.Deps{})
	w.shelf.put("part.3mf", threeMF(t, "binary"))
	w.shelf.set(bob, "read_storage", "write_storage")

	for _, by := range []string{alice, alice, bob} {
		if _, err := w.manager.Submit(
			t.Context(),
			jobs.Request{By: by, Source: jobs.Source{Storage: "shelf", Path: "part.3mf"}},
		); err != nil {
			t.Fatal(err)
		}
	}

	if listed, total := w.manager.List(
		bob,
		false,
		jobs.Filter{},
		10,
	); total != 1 || len(listed) != 1 ||
		listed[0].By != bob {
		t.Fatalf("bob lists %d of %d", len(listed), total)
	}

	if listed, total := w.manager.List(alice, false, jobs.Filter{}, 1); total != 2 || len(listed) != 1 {
		t.Fatalf("alice lists %d of %d", len(listed), total)
	}

	if _, total := w.manager.List("", true, jobs.Filter{State: jobs.Queued}, 0); total != 3 {
		t.Fatalf("everybody's queued jobs count %d", total)
	}
}

// A plate is saved as a project of its own, so the job names the models it was
// put together from. A person finds a model's jobs by it, and those of a
// project sliced as it is.
func TestTheJobsOfAModelAreListed(t *testing.T) {
	t.Parallel()

	w := setUp(t, jobs.Deps{})
	w.shelf.put("plate.3mf", threeMF(t, "binary"))
	w.shelf.put("part.3mf", threeMF(t, "binary"))
	w.shelf.set(bob, "read_storage", "write_storage")

	arm := jobs.File{Storage: "shelf", Path: "models/arm.stl"}
	leg := jobs.File{Storage: "shelf", Path: "models/leg.step"}

	submit := func(by, source string, models ...jobs.File) jobs.Job {
		t.Helper()

		job, err := w.manager.Submit(t.Context(), jobs.Request{
			By: by, Source: jobs.Source{Storage: "shelf", Path: source}, Models: models,
		})
		if err != nil {
			t.Fatal(err)
		}

		return job
	}

	both := submit(alice, "plate.3mf", arm, leg, arm)
	submit(alice, "plate.3mf", leg)
	submit(bob, "plate.3mf", arm)

	whole := submit(alice, "part.3mf")

	if !slices.Equal(both.Models, []jobs.File{arm, leg}) {
		t.Errorf("the job names %v, want each model once", both.Models)
	}

	for name, held := range map[string]struct {
		file jobs.File
		want []string
	}{
		"a model of a plate":          {arm, []string{both.ID}},
		"a project sliced as it is":   {jobs.File{Storage: "shelf", Path: "part.3mf"}, []string{whole.ID}},
		"the file of another storage": {jobs.File{Storage: "attic", Path: arm.Path}, nil},
	} {
		listed, total := w.manager.List(alice, false, jobs.Filter{File: held.file}, 0)

		var ids []string
		for _, job := range listed {
			ids = append(ids, job.ID)
		}

		if !slices.Equal(ids, held.want) || total != len(held.want) {
			t.Errorf("%s lists %v of %d, want %v", name, ids, total, held.want)
		}
	}
}

// A print is tied to a job by the file it ran. A job another person asked for
// may have written that file since, and its owner is told when.
func TestAJobSaysWhenItsFileWasReplaced(t *testing.T) {
	t.Parallel()

	w := setUp(t, jobs.Deps{})
	w.stockTwo(t)
	w.manager.Start(t.Context())

	first := w.wait(t, w.slice(t, alice, "arm.3mf", "sliced/part"))
	if first.State != jobs.Done || first.ReplacedAt != nil {
		t.Fatalf("the first job ended as %+v", first)
	}

	other := w.wait(t, w.slice(t, alice, "arm.3mf", "sliced/other"))
	second := w.wait(t, w.slice(t, bob, "leg.3mf", "sliced/part"))
	last := w.wait(t, w.slice(t, alice, "leg.3mf", "sliced/part"))

	if second.Result.Path != first.Result.Path {
		t.Fatalf("the jobs wrote %q and %q", first.Result.Path, second.Result.Path)
	}

	listed, _ := w.manager.List(alice, false, jobs.Filter{File: jobs.File{Storage: "shelf", Path: "arm.3mf"}}, 0)
	if len(listed) != 2 || listed[1].ID != first.ID || listed[1].ReplacedAt == nil ||
		listed[1].ReplacedAt.Before(*first.FinishedAt) || listed[1].ReplacedAt.After(*second.FinishedAt) {
		t.Errorf("the job whose file was replaced is listed as %+v", listed)
	}

	if listed[0].ID != other.ID || listed[0].ReplacedAt != nil {
		t.Errorf("the job whose file stands is listed as %+v", listed[0])
	}

	if again, _ := w.manager.Wait(t.Context(), first.ID, 0, time.Second); again.ReplacedAt == nil {
		t.Error("the job itself does not say that its file was replaced")
	}

	if last.ReplacedAt != nil {
		t.Error("the job that wrote the file last says that it was replaced")
	}
}

// Two jobs write one file at once. The one whose bytes are there in the end is
// the one that was not replaced, whichever of them ends first.
func TestJobsThatWriteOneFileTakeTurns(t *testing.T) {
	t.Parallel()

	w := setUp(t, jobs.Deps{})
	w.stockTwo(t)
	w.limits.Workers = 2
	w.reopen(t)

	// The first write is held after its bytes arrived and before its job knows.
	// The second is slow to say that its bytes are there.
	arrived, release := make(chan struct{}), make(chan struct{})
	there := make(chan time.Time, 1)
	w.shelf.setHold(func(write int) {
		switch write {
		case 1:
			close(arrived)
			<-release
		case 2:
			there <- time.Now()

			time.Sleep(50 * time.Millisecond)
		}
	})

	let := sync.OnceFunc(func() { close(release) })
	t.Cleanup(let)
	w.manager.Start(t.Context())

	first := w.slice(t, alice, "arm.3mf", "sliced/part")
	<-arrived

	second := w.slice(t, bob, "leg.3mf", "sliced/part")

	for deadline := time.Now().Add(20 * time.Second); ; time.Sleep(5 * time.Millisecond) {
		if job, _ := w.manager.Get(second); job.Stage == jobs.StageWriting || job.State.Final() {
			break
		}

		if time.Now().After(deadline) {
			t.Fatal("the second job never came to write")
		}
	}

	time.Sleep(50 * time.Millisecond)

	if writes := w.shelf.written(); writes != 1 {
		t.Errorf("%d jobs wrote the file at once", writes)
	}

	let()

	if job := w.wait(t, second); job.State != jobs.Done || job.ReplacedAt != nil {
		t.Errorf("the job that wrote last ended as %+v", job)
	}

	// A print that starts once the bytes are there is not one of the first job.
	if job := w.wait(t, first); job.ReplacedAt == nil || job.ReplacedAt.After(<-there) {
		t.Errorf("the job that wrote first says that its file was replaced at %v", job.ReplacedAt)
	}
}

// The job that replaced the file is forgotten before the one it replaced,
// because it was asked for first.
func TestAJobStaysReplacedOnceTheOtherIsForgotten(t *testing.T) {
	t.Parallel()

	release := make(chan struct{})

	var runs atomic.Int32

	w := setUp(t, jobs.Deps{
		Run: func(ctx context.Context, spec runner.Spec, progress runner.Progress) (runner.Result, error) {
			if runs.Add(1) == 1 {
				<-release
			}

			return runner.Run(ctx, spec, progress)
		},
	})
	w.stockTwo(t)
	w.limits.Workers, w.limits.Keep = 2, 1
	w.reopen(t)

	let := sync.OnceFunc(func() { close(release) })
	t.Cleanup(let)
	w.manager.Start(t.Context())

	slow := w.slice(t, bob, "leg.3mf", "sliced/part")

	for runs.Load() == 0 {
		time.Sleep(5 * time.Millisecond)
	}

	fast := w.wait(t, w.slice(t, alice, "arm.3mf", "sliced/part"))

	let()

	for deadline := time.Now().Add(20 * time.Second); ; time.Sleep(5 * time.Millisecond) {
		if _, held := w.manager.Get(slow); !held {
			break
		}

		if time.Now().After(deadline) {
			t.Fatal("the job over the bound was not forgotten")
		}
	}

	if job, held := w.manager.Get(fast.ID); !held || job.ReplacedAt == nil {
		t.Errorf("the job that is left is %+v", job)
	}

	w.reopen(t)

	if job, held := w.manager.Get(fast.ID); !held || job.ReplacedAt == nil {
		t.Errorf("the job is read back as %+v", job)
	}
}

// The jobs of a version that did not write the mark get it as they are read.
// Of two that ran at once it is not known which wrote last, so neither may take
// the prints of the file.
func TestTheJobsOfAnOlderVersionAreMarked(t *testing.T) {
	t.Parallel()

	w := setUp(t, jobs.Deps{})
	w.stockTwo(t)
	w.manager.Start(t.Context())

	first := w.wait(t, w.slice(t, alice, "arm.3mf", "sliced/part"))
	last := w.wait(t, w.slice(t, alice, "leg.3mf", "sliced/part"))

	w.manager.Stop()

	path := filepath.Join(w.dir, "jobs.json")

	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}

	older := regexp.MustCompile(`"replaced_at":"[^"]+",?`).ReplaceAllString(string(data), "")
	if len(older) == len(data) {
		t.Fatal("the jobs were kept without the mark")
	}

	read := func(kept string) (jobs.Job, jobs.Job) {
		t.Helper()

		w.manager.Stop()

		if err = os.WriteFile(path, []byte(kept), 0o600); err != nil {
			t.Fatal(err)
		}

		w.reopen(t)

		one, _ := w.manager.Get(first.ID)
		two, _ := w.manager.Get(last.ID)

		return one, two
	}

	one, two := read(older)
	if one.ReplacedAt == nil || !one.ReplacedAt.Equal(*last.StartedAt) {
		t.Errorf("the job whose file was replaced is read as %+v", one)
	}

	if two.ReplacedAt != nil {
		t.Errorf("the job whose file stands is read as %+v", two)
	}

	written := func(at *time.Time) string { return `"started_at":"` + at.Format(time.RFC3339Nano) + `"` }

	atOnce := strings.ReplaceAll(older, written(last.StartedAt), written(first.StartedAt))
	if atOnce == older {
		t.Fatal("the start of the last job was not found")
	}

	// From the start of the other job, the soonest it can have written.
	one, two = read(atOnce)
	for _, job := range []jobs.Job{one, two} {
		if job.ReplacedAt == nil || !job.ReplacedAt.Equal(*first.StartedAt) {
			t.Errorf("a job that ran at once with another says it was replaced at %v", job.ReplacedAt)
		}
	}
}

// A bed the project has nothing on fails the job, before the slicer runs.
func TestABedTheProjectDoesNotHaveFailsTheJob(t *testing.T) {
	t.Parallel()

	w := setUp(t, jobs.Deps{})
	w.shelf.put("part.3mf", threeMF(t, "binary"))
	w.manager.Start(t.Context())

	job, err := w.manager.Submit(t.Context(), jobs.Request{
		By: alice, Source: jobs.Source{Storage: "shelf", Path: "part.3mf"}, Selection: project.Selection{Bed: 3},
	})
	if err != nil {
		t.Fatal(err)
	}

	if done := w.wait(t, job.ID); done.Error == nil || done.Error.Code != jobs.CodeSelection {
		t.Fatalf("the job ended as %s %+v", done.State, done.Error)
	}
}

// A printer with a FAT storage keeps six characters of a long name in its 8.3
// short name. Outputs of one project, whose stems begin alike, must differ in
// those six, or the printer stores the second one over nothing.
func TestOutputNamesDifferInTheirFirstSixCharacters(t *testing.T) {
	t.Parallel()

	seen := map[string]string{}

	for bed := range 200 {
		for _, storage := range []string{"local", "usb"} {
			target := jobs.Target{
				Storage: storage,
				Path:    fmt.Sprintf("planner/project/sliced/prusaslicer-2.9.6-multibed-%03d", bed),
			}
			name := path.Base(jobs.OutputPath(target, runner.Binary))

			if !strings.HasSuffix(name, fmt.Sprintf("-prusaslicer-2.9.6-multibed-%03d.bgcode", bed)) {
				t.Fatalf("%+v is named %q, which drops the stem", target, name)
			}

			if other, taken := seen[name[:6]]; taken {
				t.Fatalf("%q and %q begin with the same six characters", other, name)
			}

			seen[name[:6]] = name
		}
	}

	got := jobs.OutputPath(jobs.Target{Storage: "local", Path: "a/b"}, runner.Binary)
	if !strings.HasPrefix(got, "a/") || strings.Count(got, "/") != 1 {
		t.Fatalf("the folder of the stem was not kept: %q", got)
	}
}

// The Slicing page ends the name of each plate it saves with random digits.
// The output is told apart by its hash, so it is named after the model alone,
// and any other name is kept as it was asked for.
func TestAPlateOfThePageIsPrintedUnderTheNameOfItsModel(t *testing.T) {
	t.Parallel()

	for stem, want := range map[string]string{
		"Sliced/bracket-0cb8de4ca5a9":        "bracket",
		"Sliced/two-words-0cb8de4ca5a9":      "two-words",
		"Sliced/0cb8de4ca5a9":                "0cb8de4ca5a9",
		"models/bracket-0cb8de4ca5a9":        "bracket-0cb8de4ca5a9",
		"Sliced/bracket-0cb8de4ca5a":         "bracket-0cb8de4ca5a",
		"Sliced/bracket-placed-202612221030": "bracket-placed",
	} {
		got := jobs.OutputPath(jobs.Target{Storage: "local", Path: stem}, runner.Text)
		if _, name, _ := strings.Cut(path.Base(got), "-"); name != want+".gcode" || path.Dir(got) != path.Dir(stem) {
			t.Errorf("%s is written as %q, want the name %q after the hash", stem, got, want)
		}
	}

	first := jobs.OutputPath(jobs.Target{Storage: "local", Path: "Sliced/bracket-0cb8de4ca5a9"}, runner.Text)
	second := jobs.OutputPath(jobs.Target{Storage: "local", Path: "Sliced/bracket-1cb8de4ca5a9"}, runner.Text)

	if first == second {
		t.Fatalf("two plates of one model are both written as %q", first)
	}
}

// A long stem is cut so the printer keeps the whole name, and the cut never
// splits a character.
func TestALongOutputNameFitsThePrinter(t *testing.T) {
	t.Parallel()

	for _, stem := range []string{strings.Repeat("a", 400), strings.Repeat("č", 200), strings.Repeat("x", 148) + "....."} {
		name := path.Base(jobs.OutputPath(jobs.Target{Storage: "local", Path: "dir/" + stem}, runner.Binary))

		if len(name) > 167 || !utf8.ValidString(name) || !strings.HasSuffix(name, ".bgcode") ||
			strings.Contains(name, "..") {
			t.Fatalf("a %d-byte stem gave %q, %d bytes", len(stem), name, len(name))
		}
	}
}

// twoObjects is a plate as the Slicing page writes it: two cubes with their
// own infill, and a modifier with its own walls in the second.
func twoObjects(t *testing.T, edit func(*fixture.Plate)) []byte {
	t.Helper()

	cube := fixture.Box{Max: [3]float64{20, 20, 10}}
	plate := fixture.Plate{Mode: "text", Objects: []fixture.Object{
		{Name: "Sparse", Solid: []fixture.Box{cube}, At: [2]float64{60, 100},
			Settings: map[string]string{"fill_density": "10%"}},
		{Name: "Dense", Solid: []fixture.Box{cube}, At: [2]float64{120, 100},
			Settings: map[string]string{"fill_density": "60%", "fill_pattern": "gyroid"},
			Volumes: []fixture.Volume{{Name: "Walls", Type: "ParameterModifier",
				Box:      fixture.Box{Min: [3]float64{0, 0, 5}, Max: [3]float64{20, 20, 10}},
				Settings: map[string]string{"perimeters": "5"}}}},
	}}

	if edit != nil {
		edit(&plate)
	}

	data, err := plate.Bytes()
	if err != nil {
		t.Fatal(err)
	}

	return data
}

func TestAProjectWithAProfileIsSlicedWithItsObjectsSettings(t *testing.T) {
	t.Parallel()

	const profile = "layer_height = 0.15\nfill_density = 20%\nfilament_type = PETG\ngcode_label_objects = disabled\n"
	type ran struct{ input, config string }
	runs := make(chan ran, 1)
	w := setUp(t, jobs.Deps{
		STLProfiles: map[string]string{"petg": profile},
		Run: func(_ context.Context, spec runner.Spec, _ runner.Progress) (runner.Result, error) {
			config, err := os.ReadFile(spec.Config)
			if err != nil {
				return runner.Result{}, err
			}
			runs <- ran{input: spec.Input, config: string(config)}

			return labelledGcode(spec, "Sparse", "Dense")
		},
	})
	w.shelf.put("plate.3mf", twoObjects(t, nil))

	for name, refused := range map[string]jobs.Request{
		"an unknown profile": {By: alice, Source: jobs.Source{Storage: "shelf", Path: "plate.3mf"}, Profile: "pla"},
		"a bed of its own": {By: alice, Source: jobs.Source{Storage: "shelf", Path: "plate.3mf"}, Profile: "petg",
			Selection: project.Selection{Bed: 1}},
	} {
		_, err := w.manager.Submit(t.Context(), refused)
		var refusal *jobs.RefusalError
		if !errors.As(err, &refusal) || refusal.Code != jobs.CodeInvalid {
			t.Errorf("%s: Submit answered %v, want %s", name, err, jobs.CodeInvalid)
		}
	}

	w.manager.Start(t.Context())
	infill := 15
	queued, err := w.manager.Submit(t.Context(), jobs.Request{
		By: alice, Source: jobs.Source{Storage: "shelf", Path: "plate.3mf"}, Profile: "petg", KeepPlacement: true,
		Settings: &settings.PrintSettings{InfillPercent: &infill},
	})
	if err != nil {
		t.Fatal(err)
	}

	done := w.wait(t, queued.ID)
	if done.State != jobs.Done || !strings.HasSuffix(done.Result.Path, "plate-petg.gcode") {
		t.Fatalf("the job ended as %s %+v %+v", done.State, done.Error, done.Result)
	}

	got := <-runs
	if filepath.Ext(got.input) != ".3mf" {
		t.Errorf("the slicer read %s, and it reads the project", got.input)
	}

	want := "layer_height = 0.15\nfill_density = 15%\nfilament_type = PETG\ngcode_label_objects = firmware\n"
	if got.config != want {
		t.Errorf("the slicer read the profile\n%s\nwant\n%s", got.config, want)
	}
}

func TestAProjectSettingPrusaSlicerDoesNotReadFailsTheJob(t *testing.T) {
	t.Parallel()

	cases := []struct {
		name string
		edit func(*fixture.Plate)
		want string
	}{
		{"a misspelt setting", func(p *fixture.Plate) {
			p.Objects[0].Settings = map[string]string{"fill_densty": "10%"}
		}, `the object "Sparse": PrusaSlicer 2.9.2 has no setting "fill_densty"`},
		{"a value out of bounds", func(p *fixture.Plate) {
			p.Objects[1].Settings["fill_density"] = "160%"
		}, `the object "Dense": fill_density is from 0 to 100`},
		{"an object setting on a modifier", func(p *fixture.Plate) {
			p.Objects[1].Volumes[0].Settings = map[string]string{"layer_height": "0.1"}
		}, `the object "Dense / Walls": layer_height is a setting of the whole object`},
		{"settings on a support blocker", func(p *fixture.Plate) {
			p.Objects[1].Volumes[0].Type = "SupportBlocker"
		}, `the SupportBlocker "Walls" of the object "Dense" has settings`},
		{"a printer setting", func(p *fixture.Plate) {
			p.Objects[0].Settings = map[string]string{"bed_temperature": "110"}
		}, `has no setting "bed_temperature"`},
	}

	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()

			w := setUp(t, jobs.Deps{STLProfiles: map[string]string{"petg": "filament_type = PETG\n"}})
			w.shelf.put("plate.3mf", twoObjects(t, c.edit))
			w.manager.Start(t.Context())

			queued, err := w.manager.Submit(t.Context(), jobs.Request{
				By: alice, Source: jobs.Source{Storage: "shelf", Path: "plate.3mf"}, Profile: "petg",
			})
			if err != nil {
				t.Fatal(err)
			}

			done := w.wait(t, queued.ID)
			if done.State != jobs.Failed || done.Error == nil || done.Error.Code != jobs.CodeSettingInvalid ||
				!strings.Contains(done.Error.Message, c.want) {
				t.Fatalf("the job ended as %s %+v, and it fails with %s: %s",
					done.State, done.Error, jobs.CodeSettingInvalid, c.want)
			}
		})
	}
}

// The slicer is given the support and seam painting of a plate as the page
// wrote it, triangle for triangle.
func TestThePaintOfAPlateReachesTheSlicer(t *testing.T) {
	t.Parallel()

	inputs := make(chan []byte, 1)
	w := setUp(t, jobs.Deps{
		STLProfiles: map[string]string{"petg": "filament_type = PETG\n"},
		Run: func(_ context.Context, spec runner.Spec, _ runner.Progress) (runner.Result, error) {
			input, err := os.ReadFile(spec.Input)
			if err != nil {
				return runner.Result{}, err
			}
			inputs <- input

			return labelledGcode(spec, "Sparse", "Dense")
		},
	})

	const painted = `slic3rpe:custom_supports="481" slic3rpe:custom_seam="8"`

	w.shelf.put("plate.3mf", twoObjects(t, func(p *fixture.Plate) {
		p.Objects[0].Paint = map[int]string{0: painted, 11: `slic3rpe:custom_seam="4"`}
		// A part turned into a modifier keeps its paint in PrusaSlicer, which
		// slices without it.
		p.Objects[1].Paint = map[int]string{14: `slic3rpe:custom_seam="4"`}
	}))
	w.manager.Start(t.Context())

	queued, err := w.manager.Submit(t.Context(), jobs.Request{
		By: alice, Source: jobs.Source{Storage: "shelf", Path: "plate.3mf"}, Profile: "petg",
	})
	if err != nil {
		t.Fatal(err)
	}

	if done := w.wait(t, queued.ID); done.State != jobs.Done {
		t.Fatalf("the job ended as %s %+v", done.State, done.Error)
	}

	input := <-inputs
	reader, err := zip.NewReader(bytes.NewReader(input), int64(len(input)))
	if err != nil {
		t.Fatal(err)
	}

	model, err := reader.Open("3D/3dmodel.model")
	if err != nil {
		t.Fatal(err)
	}

	text, err := io.ReadAll(model)
	if err != nil {
		t.Fatal(err)
	}

	for _, want := range []string{`v3="1" ` + painted + `/>`, `v2="7" v3="5" slic3rpe:custom_seam="4"/>`} {
		if !bytes.Contains(text, []byte(want)) {
			t.Errorf("the slicer's project lacks %s", want)
		}
	}

	// The modifier of Dense, triangles 12 to 23, keeps none of its paint.
	if bytes.Count(text, []byte("slic3rpe:custom_")) != 3 {
		t.Errorf("the slicer's project holds paint beyond Sparse's:\n%s", text)
	}
}

func TestPaintPrusaSlicerMisreadsFailsTheJob(t *testing.T) {
	t.Parallel()

	cases := []struct {
		name  string
		paint func(*fixture.Plate)
		want  string
	}{
		{"a split with a child missing", func(p *fixture.Plate) {
			p.Objects[0].Paint = map[int]string{4: `slic3rpe:custom_supports="41"`}
		}, `the support painting of triangle 4 of the object "Sparse" does not read: it ends before the last triangle`},
	}

	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()

			w := setUp(t, jobs.Deps{STLProfiles: map[string]string{"petg": "filament_type = PETG\n"}})
			w.shelf.put("plate.3mf", twoObjects(t, c.paint))
			w.manager.Start(t.Context())

			queued, err := w.manager.Submit(t.Context(), jobs.Request{
				By: alice, Source: jobs.Source{Storage: "shelf", Path: "plate.3mf"}, Profile: "petg",
			})
			if err != nil {
				t.Fatal(err)
			}

			done := w.wait(t, queued.ID)
			if done.State != jobs.Failed || done.Error == nil || done.Error.Code != jobs.CodeNotAProject ||
				!strings.Contains(done.Error.Message, c.want) {
				t.Fatalf("the job ended as %s %+v, and it fails with %s: %s",
					done.State, done.Error, jobs.CodeNotAProject, c.want)
			}
		})
	}
}

// footprints are where twoObjects puts each object on the bed.
var footprints = map[string][2]float64{"Sparse": {60, 100}, "Dense": {120, 100}}

// labelledGcode writes a text G-code that labels the objects named, each
// with its footprint as twoObjects puts it, as PrusaSlicer labels them.
func labelledGcode(spec runner.Spec, names ...string) (runner.Result, error) {
	return shiftedGcode(spec, 0, names...)
}

// shiftedGcode is labelledGcode with every outline moved shift mm in X, as a
// negative volume or a modifier moves the outline PrusaSlicer labels.
func shiftedGcode(spec runner.Spec, shift float64, names ...string) (runner.Result, error) {
	objects := make([]string, 0, len(names))

	for _, name := range names {
		at := footprints[name]
		at[0] += shift
		objects = append(objects, fmt.Sprintf(`{"name":%q,"polygon":[[%g,%g],[%g,%g],[%g,%g],[%g,%g]]}`, name,
			at[0]+20, at[1]+20, at[0], at[1]+20, at[0], at[1], at[0]+20, at[1]))
	}

	data := []byte("; generated by PrusaSlicer\nG28\n; objects_info = {\"objects\":[" +
		strings.Join(objects, ",") + "]}\n")
	out := filepath.Join(filepath.Dir(spec.Config), "result.gcode")

	return runner.Result{Output: out, Size: int64(len(data)), Format: runner.Text}, os.WriteFile(out, data, 0o600)
}

// The project a job with a saved profile slices holds the objects and their
// own settings, and none of the project's own: its print settings, its bed
// and its custom G-code would otherwise reach the slicer for each key the
// profile leaves out.
func TestAProfileJobSlicesTheObjectsAloneWithTheProfile(t *testing.T) {
	t.Parallel()

	entries := make(chan []string, 1)
	w := setUp(t, jobs.Deps{
		STLProfiles: map[string]string{"petg": "filament_type = PETG\n"},
		Run: func(_ context.Context, spec runner.Spec, _ runner.Progress) (runner.Result, error) {
			archive, err := zip.OpenReader(spec.Input)
			if err != nil {
				return runner.Result{}, err
			}

			names := make([]string, 0, len(archive.File))
			for _, f := range archive.File {
				names = append(names, f.Name)
			}

			_ = archive.Close() // read-only
			slices.Sort(names)
			entries <- names

			return labelledGcode(spec, "Sparse", "Dense")
		},
	})
	// The project's own bed is 100 mm wide, and Dense stands at X 120 to 140:
	// on the profile's bed, and off the project's.
	w.shelf.put("plate.3mf", twoObjects(t, func(p *fixture.Plate) {
		p.Extra = []fixture.Entry{
			{Name: "Metadata/Slic3r_PE.config", Body: "; temperature = 205\n" +
				"; bed_shape = 0x0,100x0,100x100,0x100\n; start_gcode = M117 FROM THE PROJECT\n"},
			{Name: "Metadata/Prusa_Slicer_custom_gcode_per_print_z.xml", Body: `<?xml version="1.0"?>` +
				`<custom_gcodes_per_print_z><code print_z="2" type="4" extruder="1" color="" ` +
				`extra="" gcode="M117 EMBEDDED"/><mode value="SingleExtruder"/></custom_gcodes_per_print_z>`},
			{Name: "Metadata/Prusa_Slicer_layer_config_ranges.xml", Body: "<objects/>"},
		}
	}))
	w.manager.Start(t.Context())

	queued, err := w.manager.Submit(t.Context(), jobs.Request{
		By: alice, Source: jobs.Source{Storage: "shelf", Path: "plate.3mf"}, Profile: "petg",
	})
	if err != nil {
		t.Fatal(err)
	}

	if done := w.wait(t, queued.ID); done.State != jobs.Done || len(done.Result.Objects) != 2 {
		t.Fatalf("the job ended as %s %+v %+v", done.State, done.Error, done.Result)
	}

	want := []string{"3D/3dmodel.model", "Metadata/Slic3r_PE_model.config", "[Content_Types].xml", "_rels/.rels"}
	if got := <-entries; !slices.Equal(got, want) {
		t.Fatalf("the slicer read a project of %v, and it reads %v", got, want)
	}
}

// PrusaSlicer leaves out an object that stands outside the profile's print
// volume and writes the rest. The job says so and fails.
func TestAProfileJobFailsWhenTheGcodeLeavesAnObjectOut(t *testing.T) {
	t.Parallel()

	for name, labelled := range map[string][]string{"one left out": {"Sparse"}, "none labelled": {}} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			w := setUp(t, jobs.Deps{
				STLProfiles: map[string]string{"petg": "filament_type = PETG\n"},
				Run: func(_ context.Context, spec runner.Spec, _ runner.Progress) (runner.Result, error) {
					return labelledGcode(spec, labelled...)
				},
			})
			w.shelf.put("plate.3mf", twoObjects(t, nil))
			w.manager.Start(t.Context())

			queued, err := w.manager.Submit(t.Context(), jobs.Request{
				By: alice, Source: jobs.Source{Storage: "shelf", Path: "plate.3mf"}, Profile: "petg",
			})
			if err != nil {
				t.Fatal(err)
			}

			done := w.wait(t, queued.ID)
			if done.State != jobs.Failed || done.Error == nil || !strings.Contains(done.Error.Message, `"Dense"`) {
				t.Fatalf("the job ended as %s %+v, and it fails naming Dense", done.State, done.Error)
			}
		})
	}
}

func TestAProfileJobRefusesAnObjectMarkedNotToPrint(t *testing.T) {
	t.Parallel()

	w := setUp(t, jobs.Deps{
		STLProfiles: map[string]string{"petg": "filament_type = PETG\n"},
		Run: func(_ context.Context, spec runner.Spec, _ runner.Progress) (runner.Result, error) {
			return labelledGcode(spec, "Sparse")
		},
	})
	w.shelf.put("plate.3mf", twoObjects(t, func(p *fixture.Plate) { p.Objects[1].Unprintable = true }))
	w.manager.Start(t.Context())

	queued, err := w.manager.Submit(t.Context(), jobs.Request{
		By: alice, Source: jobs.Source{Storage: "shelf", Path: "plate.3mf"}, Profile: "petg",
	})
	if err != nil {
		t.Fatal(err)
	}

	done := w.wait(t, queued.ID)
	if done.State != jobs.Failed || done.Error == nil || done.Error.Code != jobs.CodeSelection ||
		!strings.Contains(done.Error.Message, `"Dense" is marked not to print`) {
		t.Fatalf("the job ended as %s %+v", done.State, done.Error)
	}
}

// PrusaSlicer names each label after its object, and the outline it labels
// moves with a negative volume or a modifier. A job matches the labels by
// name, so an outline moved 5 mm still accounts for its object, and an
// object of modifiers alone, which prints nothing and has no label, is not
// looked for.
func TestAProfileJobMatchesTheLabelsByName(t *testing.T) {
	t.Parallel()

	w := setUp(t, jobs.Deps{
		STLProfiles: map[string]string{"petg": "filament_type = PETG\n"},
		Run: func(_ context.Context, spec runner.Spec, _ runner.Progress) (runner.Result, error) {
			return shiftedGcode(spec, 5, "Sparse", "Dense")
		},
	})
	w.shelf.put("plate.3mf", twoObjects(t, func(p *fixture.Plate) {
		p.Objects[1].Volumes = append(p.Objects[1].Volumes, fixture.Volume{Name: "Cut", Type: "NegativeVolume",
			Box: fixture.Box{Min: [3]float64{-1, -1, -1}, Max: [3]float64{10, 21, 11}}})
		p.Objects = append(p.Objects, fixture.Object{Name: "Region", At: [2]float64{180, 100},
			Volumes: []fixture.Volume{{Name: "Only", Type: "ParameterModifier",
				Box: fixture.Box{Max: [3]float64{10, 10, 10}}, Settings: map[string]string{"perimeters": "4"}}}})
	}))
	w.manager.Start(t.Context())

	queued, err := w.manager.Submit(t.Context(), jobs.Request{
		By: alice, Source: jobs.Source{Storage: "shelf", Path: "plate.3mf"}, Profile: "petg",
	})
	if err != nil {
		t.Fatal(err)
	}

	if done := w.wait(t, queued.ID); done.State != jobs.Done {
		t.Fatalf("the job ended as %s %+v", done.State, done.Error)
	}
}

// PrusaSlicer reads each metadata entry of the model config by its type
// attribute, wherever the entry stands. An entry hidden inside an element
// that a reader following the nesting skips still reaches the check.
func TestAProfileJobChecksASettingHiddenInTheModelConfig(t *testing.T) {
	t.Parallel()

	ran := false
	w := setUp(t, jobs.Deps{
		STLProfiles: map[string]string{"petg": "filament_type = PETG\n"},
		Run: func(_ context.Context, spec runner.Spec, _ runner.Progress) (runner.Result, error) {
			ran = true

			return labelledGcode(spec, "Sparse", "Dense")
		},
	})
	w.shelf.put("plate.3mf", twoObjects(t, func(p *fixture.Plate) {
		p.EditConfig = func(config string) string {
			return strings.Replace(config, "</object>",
				`<hidden><metadata type="object" key="start_gcode" value="M117 HIDDEN"/></hidden></object>`, 1)
		}
	}))
	w.manager.Start(t.Context())

	queued, err := w.manager.Submit(t.Context(), jobs.Request{
		By: alice, Source: jobs.Source{Storage: "shelf", Path: "plate.3mf"}, Profile: "petg",
	})
	if err != nil {
		t.Fatal(err)
	}

	done := w.wait(t, queued.ID)
	if done.State != jobs.Failed || done.Error == nil || done.Error.Code != jobs.CodeSettingInvalid ||
		!strings.Contains(done.Error.Message, "start_gcode") || ran {
		t.Fatalf("the job ended as %s %+v, ran %v, and it fails on start_gcode before the slicer runs",
			done.State, done.Error, ran)
	}
}

// rawLabels writes a text G-code whose objects_info names the objects as
// given, unescaped, as PrusaSlicer writes them.
func rawLabels(spec runner.Spec, names ...string) (runner.Result, error) {
	objects := make([]string, 0, len(names))
	var body strings.Builder
	for id, name := range names {
		fmt.Fprintf(&body, "M486 S%d\nM486 S-1\n", id)
		objects = append(objects, `{"name":"`+name+`","polygon":[[0,0],[1,0],[1,1]]}`)
	}

	data := []byte("; generated by PrusaSlicer\nG28\n" + body.String() + "; objects_info = {\"objects\":[" +
		strings.Join(objects, ",") + "]}\n")
	out := filepath.Join(filepath.Dir(spec.Config), "result.gcode")

	return runner.Result{Output: out, Size: int64(len(data)), Format: runner.Text}, os.WriteFile(out, data, 0o600)
}

// PrusaSlicer can substitute a name or write a name that breaks the JSON.
// The job checks how many distinct instances the G-code labels.
func TestAProfileJobCountsTheLabels(t *testing.T) {
	t.Parallel()

	const nameWithQuote = `x{"name":y`

	cube := fixture.Box{Max: [3]float64{20, 20, 10}}
	plate := func(p *fixture.Plate) {
		p.Objects = []fixture.Object{
			{Name: "", Solid: []fixture.Box{cube}, At: [2]float64{10, 10}},
			{Name: nameWithQuote, Solid: []fixture.Box{cube}, At: [2]float64{40, 10}},
			{Name: "Twin", Solid: []fixture.Box{cube}, At: [2]float64{70, 10}},
			{Name: "Twin", Solid: []fixture.Box{cube}, At: [2]float64{100, 10}},
		}
	}

	cases := []struct {
		name   string
		labels []string
		fails  bool
	}{
		{"every object, named PrusaSlicer's way", []string{"prepared_1", nameWithQuote, "Twin", "Twin"}, false},
		{"one object left out with unreadable metadata", []string{"prepared_1", nameWithQuote, "Twin"}, true},
	}

	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()

			w := setUp(t, jobs.Deps{
				STLProfiles: map[string]string{"petg": "filament_type = PETG\n"},
				Run: func(_ context.Context, spec runner.Spec, _ runner.Progress) (runner.Result, error) {
					return rawLabels(spec, c.labels...)
				},
			})
			w.shelf.put("plate.3mf", twoObjects(t, plate))
			w.manager.Start(t.Context())

			queued, err := w.manager.Submit(t.Context(), jobs.Request{
				By: alice, Source: jobs.Source{Storage: "shelf", Path: "plate.3mf"}, Profile: "petg",
			})
			if err != nil {
				t.Fatal(err)
			}

			done := w.wait(t, queued.ID)
			switch {
			case !c.fails && done.State != jobs.Done:
				t.Fatalf("the job ended as %s %+v", done.State, done.Error)
			case c.fails && (done.State != jobs.Failed || done.Error == nil || done.Error.Code != jobs.CodeSelection ||
				!strings.Contains(done.Error.Message, "labels 3 of the project's 4 objects")):
				t.Fatalf("the job ended as %s %+v, and it fails on 3 labels of 4", done.State, done.Error)
			}
		})
	}
}

// The project the Slicing page writes for its test plate, read with the
// module's own reader and checked as a job checks it.
func TestTheProjectThePageWritesIsSliced(t *testing.T) {
	t.Parallel()

	written, err := os.ReadFile("../../ui/src/plate/testdata/plate-objects.3mf")
	if err != nil {
		t.Fatal(err)
	}

	read, err := threemf.Read(t.Context(), bytes.NewReader(written), int64(len(written)), threemf.Limits{})
	if err != nil {
		t.Fatalf("the reader refused the page's project: %v", err)
	}

	if read.Producer.Dialect != threemf.DialectPrusaSlicer2 || len(read.Objects) != 3 {
		t.Fatalf("the project reads as %s with %d objects", read.Producer.Dialect, len(read.Objects))
	}

	w := setUp(t, jobs.Deps{
		STLProfiles: map[string]string{"petg": "filament_type = PETG\n"},
		Run: func(_ context.Context, spec runner.Spec, _ runner.Progress) (runner.Result, error) {
			return labelledGcode(spec, "Sparse", "Dense", "Tee")
		},
	})
	w.shelf.put("plate.3mf", written)
	w.manager.Start(t.Context())

	queued, err := w.manager.Submit(t.Context(), jobs.Request{
		By: alice, Source: jobs.Source{Storage: "shelf", Path: "plate.3mf"}, Profile: "petg",
	})
	if err != nil {
		t.Fatal(err)
	}

	if done := w.wait(t, queued.ID); done.State != jobs.Done || len(done.Result.Objects) != 3 {
		t.Fatalf("the page's project ended as %s %+v", done.State, done.Error)
	}
}
