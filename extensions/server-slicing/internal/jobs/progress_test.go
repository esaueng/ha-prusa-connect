package jobs_test

import (
	"context"
	"testing"
	"testing/synctest"
	"time"

	"github.com/prusa3d/server-slicing/internal/jobs"
	"github.com/prusa3d/server-slicing/internal/runner"
)

// steppedRun reports each percent of steps as the slicer's progress, and waits
// on next before each one, so a test says when the slicer moves on.
func steppedRun(next <-chan struct{}, steps ...int) jobs.RunFunc {
	return func(ctx context.Context, _ runner.Spec, progress runner.Progress) (runner.Result, error) {
		for _, percent := range steps {
			select {
			case <-next:
			case <-ctx.Done():
				return runner.Result{}, ctx.Err()
			}

			progress(percent, "Making infill")
		}

		<-ctx.Done()

		return runner.Result{}, ctx.Err()
	}
}

// waitFor reads the job until check holds, with the manager's own wait, so
// the test reads what a page following the job reads.
func waitFor(t *testing.T, w *world, id string, check func(jobs.Job) bool) jobs.Job {
	t.Helper()

	job, _ := w.manager.Get(id)
	for range 50 {
		if check(job) {
			return job
		}

		job, _ = w.manager.Wait(t.Context(), id, job.Revision, jobs.MaxWait)
	}

	t.Fatalf("the job never reached the state the test waits for: %+v", job)

	return jobs.Job{}
}

func TestAReaderWaitsForTheNextChangeOfAJob(t *testing.T) {
	t.Parallel()

	synctest.Test(t, func(t *testing.T) {
		next := make(chan struct{})
		w := setUp(t, jobs.Deps{Run: steppedRun(next, 30, 60)})
		w.shelf.put("part.3mf", threeMF(t, "binary"))
		w.manager.Start(t.Context())

		job, err := w.manager.Submit(t.Context(), jobs.Request{
			By: alice, Source: jobs.Source{Storage: "shelf", Path: "part.3mf"},
		})
		if err != nil {
			t.Fatal(err)
		}

		started := waitFor(t, w, job.ID, func(j jobs.Job) bool { return j.Stage == jobs.StageStarting })

		// Nothing moves, so the reader waits its whole wait and is answered
		// the job as it was.
		before := time.Now()
		same, found := w.manager.Wait(t.Context(), job.ID, started.Revision, 2*time.Second)
		if !found || same.Revision != started.Revision || time.Since(before) != 2*time.Second {
			t.Fatalf("a wait with no change answered %+v after %s", same, time.Since(before))
		}

		// A reader that waits is woken by the slicer's next line, at once.
		woken := make(chan jobs.Job, 1)
		go func() {
			moved, _ := w.manager.Wait(t.Context(), job.ID, started.Revision, jobs.MaxWait)
			woken <- moved
		}()

		synctest.Wait()

		before = time.Now()
		next <- struct{}{}

		moved := <-woken
		if moved.Progress != 30 || moved.Stage != jobs.StageSlicing || moved.Step != "Making infill" {
			t.Fatalf("the woken reader read %+v", moved)
		}

		if waited := time.Since(before); waited != 0 {
			t.Fatalf("the reader was answered %s after the change", waited)
		}

		// A reader that names an older revision is answered at once.
		old, _ := w.manager.Wait(t.Context(), job.ID, started.Revision, jobs.MaxWait)
		if old.Revision != moved.Revision {
			t.Fatalf("a reader behind the job read revision %d of %d", old.Revision, moved.Revision)
		}

		// A wait over the bound waits the bound and no longer.
		before = time.Now()
		_, _ = w.manager.Wait(t.Context(), job.ID, moved.Revision, time.Hour)
		if waited := time.Since(before); waited != jobs.MaxWait {
			t.Fatalf("a wait of an hour waited %s", waited)
		}

		canceled, err := w.manager.Cancel(job.ID, alice, false)
		if err != nil || canceled.Stage != jobs.StageStopping || canceled.Revision <= moved.Revision {
			t.Fatalf("the cancel answered %+v, %v", canceled, err)
		}

		ended := waitFor(t, w, job.ID, func(j jobs.Job) bool { return j.State.Final() })
		if ended.State != jobs.Canceled || ended.Stage != "" {
			t.Fatalf("the job ended as %+v", ended)
		}

		// A job that has ended is answered at once, whatever revision is named.
		before = time.Now()
		if final, _ := w.manager.Wait(
			t.Context(),
			job.ID,
			ended.Revision,
			jobs.MaxWait,
		); final.State != jobs.Canceled ||
			time.Since(before) != 0 {
			t.Fatalf("a wait on an ended job answered %+v after %s", final, time.Since(before))
		}
	})
}

func TestTheReadersThatWaitAreBounded(t *testing.T) {
	t.Parallel()

	synctest.Test(t, func(t *testing.T) {
		next := make(chan struct{})
		w := setUp(t, jobs.Deps{Run: steppedRun(next, 50)})
		w.shelf.put("part.3mf", threeMF(t, "binary"))
		w.manager.Start(t.Context())

		job, err := w.manager.Submit(t.Context(), jobs.Request{
			By: alice, Source: jobs.Source{Storage: "shelf", Path: "part.3mf"},
		})
		if err != nil {
			t.Fatal(err)
		}

		started := waitFor(t, w, job.ID, func(j jobs.Job) bool { return j.Stage == jobs.StageStarting })

		woken := make(chan jobs.Job, jobs.MaxWaiting)
		for range jobs.MaxWaiting {
			go func() {
				moved, _ := w.manager.Wait(t.Context(), job.ID, started.Revision, jobs.MaxWait)
				woken <- moved
			}()
		}

		synctest.Wait()

		// One more is answered at once, as the job is, and holds no call.
		before := time.Now()
		if extra, _ := w.manager.Wait(t.Context(), job.ID, started.Revision, jobs.MaxWait); extra.Revision !=
			started.Revision || time.Since(before) != 0 {
			t.Fatalf("the reader over the bound answered %+v after %s", extra, time.Since(before))
		}

		next <- struct{}{}

		var moved jobs.Job
		for range jobs.MaxWaiting {
			if moved = <-woken; moved.Progress != 50 {
				t.Fatalf("a waiting reader read %+v", moved)
			}
		}

		// The readers that were answered gave their places back.
		go func() {
			stopping, _ := w.manager.Wait(t.Context(), job.ID, moved.Revision, jobs.MaxWait)
			woken <- stopping
		}()

		synctest.Wait()

		if _, err = w.manager.Cancel(job.ID, alice, false); err != nil {
			t.Fatal(err)
		}

		// The reader waited and the cancel woke it. It reads the job as it is
		// when it wakes, which may be past the stopping already.
		if after := <-woken; after.Revision <= moved.Revision ||
			(after.Stage != jobs.StageStopping && after.State != jobs.Canceled) {
			t.Fatalf("a reader after the others read %+v", after)
		}
	})
}

// A second cancel of a job that is stopping changes nothing: its revision
// stays, and a reader waiting on that revision is not woken.
func TestASecondCancelOfAStoppingJobChangesNothing(t *testing.T) {
	t.Parallel()

	synctest.Test(t, func(t *testing.T) {
		// A slicer that stops only when the test lets it, so the job stays
		// stopping.
		stopped := make(chan struct{})
		w := setUp(
			t,
			jobs.Deps{Run: func(ctx context.Context, _ runner.Spec, _ runner.Progress) (runner.Result, error) {
				<-ctx.Done()
				<-stopped

				return runner.Result{}, ctx.Err()
			}},
		)
		w.shelf.put("part.3mf", threeMF(t, "binary"))
		w.manager.Start(t.Context())

		job, err := w.manager.Submit(t.Context(), jobs.Request{
			By: alice, Source: jobs.Source{Storage: "shelf", Path: "part.3mf"},
		})
		if err != nil {
			t.Fatal(err)
		}

		waitFor(t, w, job.ID, func(j jobs.Job) bool { return j.Stage == jobs.StageStarting })

		first, err := w.manager.Cancel(job.ID, alice, false)
		if err != nil || first.Stage != jobs.StageStopping {
			t.Fatalf("the first cancel answered %+v, %v", first, err)
		}

		woken := make(chan jobs.Job, 1)
		go func() {
			read, _ := w.manager.Wait(t.Context(), job.ID, first.Revision, jobs.MaxWait)
			woken <- read
		}()

		synctest.Wait()

		second, err := w.manager.Cancel(job.ID, alice, false)
		if err != nil || second.Revision != first.Revision || second.Stage != jobs.StageStopping {
			t.Fatalf("the second cancel answered %+v, %v, after revision %d", second, err, first.Revision)
		}

		synctest.Wait()

		select {
		case read := <-woken:
			t.Fatalf("the second cancel woke a reader with %+v", read)
		default:
		}

		close(stopped)

		if read := <-woken; read.State != jobs.Canceled {
			t.Fatalf("the reader woke to %+v", read)
		}
	})
}
