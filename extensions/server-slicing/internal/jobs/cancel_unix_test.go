//go:build unix

package jobs_test

import (
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/prusa3d/server-slicing/internal/jobs"
)

// A person who cancels a running job stops the slicer and every process it
// started, and the job leaves no file behind: none in the storage and none
// in the module's own directory.
func TestACanceledJobStopsTheSlicerAndLeavesNoFile(t *testing.T) {
	t.Parallel()

	w := setUp(t, jobs.Deps{})
	w.shelf.put("part.3mf", threeMF(t, "hang"))
	w.manager.Start(t.Context())

	job, err := w.manager.Submit(t.Context(), jobs.Request{
		By: alice, Source: jobs.Source{Storage: "shelf", Path: "part.3mf"},
	})
	if err != nil {
		t.Fatal(err)
	}

	// The stand-in prints its process id as its first line, which the job
	// shows as its step.
	running := poll(t, w, job.ID, func(j jobs.Job) bool { return strings.HasPrefix(j.Step, "pid ") })

	group, err := strconv.Atoi(strings.TrimPrefix(running.Step, "pid "))
	if err != nil {
		t.Fatal(err)
	}

	// The stand-in waits on a sleep it started, in the same process group.
	if err = syscall.Kill(-group, 0); err != nil {
		t.Fatalf("the slicer's process group %d is not running: %v", group, err)
	}

	asked := time.Now()

	if _, err = w.manager.Cancel(job.ID, alice, false); err != nil {
		t.Fatal(err)
	}

	ended := poll(t, w, job.ID, func(j jobs.Job) bool { return j.State.Final() })
	if ended.State != jobs.Canceled || ended.Error != nil {
		t.Fatalf("the job ended as %s %+v", ended.State, ended.Error)
	}

	// The slicer's sleep has 60 seconds to go, and a process that lived
	// through the stop would hold the output open for the five seconds the
	// runner waits on it. The cancel waited for neither.
	if took := time.Since(asked); took > 3*time.Second {
		t.Fatalf("the cancel took %s", took)
	}

	if err = syscall.Kill(-group, 0); !errors.Is(err, syscall.ESRCH) {
		t.Fatalf("a process of the slicer's group %d is still there: %v", group, err)
	}

	if _, found := w.shelf.get("part.gcode"); found || w.shelf.writes != 0 {
		t.Fatalf("the canceled job wrote %d files into the storage", w.shelf.writes)
	}

	left, err := os.ReadDir(filepath.Join(w.dir, "work"))
	if err != nil {
		t.Fatal(err)
	}

	if len(left) != 0 {
		t.Fatalf("the canceled job left %d entries in the module's work directory", len(left))
	}
}

// poll reads the job until check holds.
func poll(t *testing.T, w *world, id string, check func(jobs.Job) bool) jobs.Job {
	t.Helper()

	for deadline := time.Now().Add(30 * time.Second); time.Now().Before(deadline); time.Sleep(10 * time.Millisecond) {
		if job, _ := w.manager.Get(id); check(job) {
			return job
		}
	}

	t.Fatal("the job never reached the state the test waits for")

	return jobs.Job{}
}
