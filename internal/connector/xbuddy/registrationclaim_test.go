package xbuddy

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/prusa3d/prusa-connect/internal/kernel/admission"
	"github.com/prusa3d/prusa-connect/sdk/connectorapi/connectorapitest"
)

// A printer that lost its token, for example at a factory reset, asks again.
// The approval of its new code gives it a new token and takes back the old one,
// and a restart in between changes nothing.
func TestAnApprovedClaimReplacesTheRegistrationBeforeIt(t *testing.T) {
	t.Parallel()

	for _, mode := range []Mode{ModeToken, ModeBoth} {
		t.Run(string(mode), func(t *testing.T) {
			t.Parallel()

			store := newMemoryRegistrations()
			registry := newRegistrar(mode, 0)
			require.NoError(t, registry.restore(t.Context(), "xbuddy", "printer", store))
			_, oldToken := approvedPrinter(t, registry, "FP-1")

			claim, _, err := registry.begin(t.Context(), Registration{Fingerprint: "FP-1", Firmware: "9.2.0"})
			require.NoError(t, err)
			require.Equal(t, []string{claim}, store.announced, "nobody was told about the new code")
			require.NotContains(t, store.rows, claim, "a code nobody approved replaced the approved row")

			waiting := registry.pending()
			require.Len(t, waiting, 1)
			require.Equal(t, claim, waiting[0].Code)

			_, err = registry.authenticate("FP-1", oldToken)
			require.NoError(t, err, "asking again took the old token back before anybody decided")

			_, err = registry.Approve(t.Context(), claim, "user:ada")
			require.NoError(t, err)
			require.Empty(t, registry.pending())

			issued, err := registry.complete(t.Context(), claim)
			require.NoError(t, err)

			restarted := newRegistrar(mode, 0)
			require.NoError(t, restarted.restore(t.Context(), "xbuddy", "printer", store))
			require.Len(t, store.rows, 1, "the printer has more than one row")

			for name, table := range map[string]*registrar{"this process": registry, "the next process": restarted} {
				_, err = table.authenticate("FP-1", issued.Token)
				require.NoError(t, err, "%s refused the new token", name)
				_, err = table.authenticate("FP-1", oldToken)
				require.ErrorIs(t, err, ErrRefused, "%s still accepts the old token", name)

				held, ok := table.registrationFor("FP-1")
				require.True(t, ok)
				require.Equal(t, "9.2.0", held.Firmware)
			}
		})
	}
}

// Turning a claim away is not a decision about the printer that is already in.
func TestARejectedClaimLeavesTheApprovedRegistration(t *testing.T) {
	t.Parallel()

	store := newMemoryRegistrations()
	registry := newRegistrar(ModeBoth, 0)
	require.NoError(t, registry.restore(t.Context(), "xbuddy", "printer", store))
	code, token := approvedPrinter(t, registry, "FP-1")

	claim, _, err := registry.begin(t.Context(), Registration{Fingerprint: "FP-1"})
	require.NoError(t, err)
	require.NoError(t, registry.Reject(t.Context(), claim))

	_, err = registry.complete(t.Context(), claim)
	require.ErrorIs(t, err, ErrUnknownCode)
	_, err = registry.authenticate("FP-1", token)
	require.NoError(t, err, "rejecting the claim took the printer's token")
	require.Contains(t, store.rows, code)
}

// One printer has one waiting code, so an operator cannot approve the wrong one
// and a caller that keeps asking does not fill the table.
func TestASecondClaimReplacesTheFirst(t *testing.T) {
	t.Parallel()

	registry := newRegistrar(ModeToken, 0)
	_, token := approvedPrinter(t, registry, "FP-1")

	first, _, err := registry.begin(t.Context(), Registration{Fingerprint: "FP-1"})
	require.NoError(t, err)
	second, _, err := registry.begin(t.Context(), Registration{Fingerprint: "FP-1"})
	require.NoError(t, err)
	require.NotEqual(t, first, second)

	_, err = registry.Approve(t.Context(), first, "user:ada")
	require.ErrorIs(t, err, ErrUnknownCode)
	require.Len(t, registry.pending(), 1)
	require.Len(t, registry.byCode, 2)

	_, err = registry.authenticate("FP-1", token)
	require.NoError(t, err)
}

// A claim runs out like any other code, and the printer may ask once more.
func TestAClaimNobodyApprovedExpires(t *testing.T) {
	t.Parallel()

	now := time.Date(2026, time.September, 2, 12, 0, 0, 0, time.UTC)
	registry := newRegistrar(ModeToken, 0)
	registry.now = func() time.Time { return now }
	_, token := approvedPrinter(t, registry, "FP-1")

	claim, _, err := registry.begin(t.Context(), Registration{Fingerprint: "FP-1"})
	require.NoError(t, err)

	now = now.Add(defaultRegistrationTTL + time.Minute)

	require.Empty(t, registry.pending())
	_, err = registry.Approve(t.Context(), claim, "user:ada")
	require.ErrorIs(t, err, ErrUnknownCode)
	_, err = registry.authenticate("FP-1", token)
	require.NoError(t, err)

	_, _, err = registry.begin(t.Context(), Registration{Fingerprint: "FP-1"})
	require.NoError(t, err)
	require.Len(t, registry.pending(), 1)
}

// A printer removed from the server takes its waiting claim with it, so the code
// on its screen cannot be approved for a record that is gone.
func TestRemovingAPrinterTakesItsClaim(t *testing.T) {
	t.Parallel()

	registry := newRegistrar(ModeToken, 0)
	approvedPrinter(t, registry, "FP-1")
	claim, _, err := registry.begin(t.Context(), Registration{Fingerprint: "FP-1"})
	require.NoError(t, err)

	require.NoError(t, registry.forgetDevice(t.Context(), "FP-1", time.Now().Add(time.Second)))

	_, err = registry.Approve(t.Context(), claim, "user:ada")
	require.ErrorIs(t, err, ErrUnknownCode)
	require.Empty(t, registry.pending())
	require.Empty(t, registry.claims)
	require.Empty(t, registry.byCode)
}

// The websocket header has the first sixteen characters of a fingerprint, and
// the oldest registration with those characters owns them. An approved claim
// keeps that place, so another registration cannot take the header over.
func TestAnApprovedClaimKeepsTheHeaderOfThePrinter(t *testing.T) {
	t.Parallel()

	const header = "C2UV69LUJ3KIRTJF"

	registry := newRegistrar(ModeBoth, 0)
	approvedPrinter(t, registry, header+"-THE-PRINTER")
	approvedPrinter(t, registry, header+"-ANOTHER-ONE")

	_, token := approvedPrinter(t, registry, header+"-THE-PRINTER")

	known, err := registry.authenticate(header, token)
	require.NoError(t, err, "the printer lost its header when its claim was approved")
	require.Equal(t, header+"-THE-PRINTER", known)
}

// failingSave is a store whose Save fails while fail is set.
type failingSave struct {
	*memoryRegistrations

	fail bool
}

func (f *failingSave) Save(ctx context.Context, record admission.Record) error {
	if f.fail {
		return errDiskGone
	}

	return f.memoryRegistrations.Save(ctx, record)
}

// An operator who reads that the approval failed has approved nothing. The
// printer waits on, its old token works, and the same approval can be made
// again.
func TestAnApprovalTheStoreDidNotTakeChangesNothing(t *testing.T) {
	t.Parallel()

	for _, mode := range []Mode{ModeToken, ModeBoth} {
		t.Run(string(mode), func(t *testing.T) {
			t.Parallel()

			store := &failingSave{memoryRegistrations: newMemoryRegistrations()}
			registry := newRegistrar(mode, 0)
			require.NoError(t, registry.restore(t.Context(), "xbuddy", "printer", store))
			_, token := approvedPrinter(t, registry, "FP-1")
			claim, _, err := registry.begin(t.Context(), Registration{Fingerprint: "FP-1"})
			require.NoError(t, err)

			store.fail = true
			_, err = registry.Approve(t.Context(), claim, "user:ada")
			require.Error(t, err)

			store.fail = false
			_, err = registry.complete(t.Context(), claim)
			require.ErrorIs(t, err, ErrRegistrationPending, "the printer got in on an approval that failed")
			require.Len(t, registry.pending(), 1)

			restarted := newRegistrar(mode, 0)
			require.NoError(t, restarted.restore(t.Context(), "xbuddy", "printer", store))

			for name, table := range map[string]*registrar{"this process": registry, "the next process": restarted} {
				_, err = table.authenticate("FP-1", token)
				require.NoError(t, err, "%s took the old token back", name)
			}

			_, err = registry.Approve(t.Context(), claim, "user:ada")
			require.NoError(t, err)
			issued, err := registry.complete(t.Context(), claim)
			require.NoError(t, err)
			_, err = registry.authenticate("FP-1", issued.Token)
			require.NoError(t, err)
			require.Len(t, store.rows, 1)
			require.True(t, store.rows[claim].Approved)
		})
	}
}

// The same holds for a printer nobody approved before.
func TestAFirstApprovalTheStoreDidNotTakeChangesNothing(t *testing.T) {
	t.Parallel()

	store := &failingSave{memoryRegistrations: newMemoryRegistrations()}
	registry := newRegistrar(ModeBoth, 0)
	require.NoError(t, registry.restore(t.Context(), "xbuddy", "printer", store))
	code, _, err := registry.begin(t.Context(), Registration{Fingerprint: "FP-1"})
	require.NoError(t, err)

	store.fail = true
	_, err = registry.Approve(t.Context(), code, "user:ada")
	require.Error(t, err)

	store.fail = false
	_, err = registry.complete(t.Context(), code)
	require.ErrorIs(t, err, ErrRegistrationPending)
	require.Empty(t, registry.tokens)
	require.Empty(t, registry.fingerprints)
	require.False(t, registry.pending()[0].Approved)
}

// A printer whose registration could not be stored never got the code, so its
// next request must not be refused because of that code.
func TestAPrinterWhoseRegistrationWasNotStoredMayAskAgain(t *testing.T) {
	t.Parallel()

	store := &failingSave{memoryRegistrations: newMemoryRegistrations()}
	now := time.Date(2026, time.September, 2, 12, 0, 0, 0, time.UTC)
	registry := newRegistrar(ModeToken, 0)
	registry.now = func() time.Time { return now }
	require.NoError(t, registry.restore(t.Context(), "xbuddy", "printer", store))

	// Once for a printer the table does not know, and once for one whose code
	// ran out and whose old row is still stored.
	for range 2 {
		store.fail = true
		_, _, err := registry.begin(t.Context(), Registration{Fingerprint: "FP-1"})
		require.Error(t, err)

		store.fail = false
		code, _, err := registry.begin(t.Context(), Registration{Fingerprint: "FP-1"})
		require.NoError(t, err, "the printer is refused for a code it never got")
		require.Len(t, store.rows, 1)
		require.Contains(t, store.rows, code)

		now = now.Add(defaultRegistrationTTL + time.Minute)
	}
}

// heldSave is a store that keeps its next Save waiting once hold was called.
type heldSave struct {
	*memoryRegistrations

	mu      sync.Mutex
	entered chan struct{}
	release chan error
}

// hold makes the next Save close entered and wait for release. An error sent on
// release is what that Save answers.
func (h *heldSave) hold() (entered chan struct{}, release chan error) {
	h.mu.Lock()
	defer h.mu.Unlock()

	h.entered, h.release = make(chan struct{}), make(chan error, 1)

	return h.entered, h.release
}

func (h *heldSave) Save(ctx context.Context, record admission.Record) error {
	h.mu.Lock()
	entered, release := h.entered, h.release
	h.entered, h.release = nil, nil
	h.mu.Unlock()

	if entered != nil {
		close(entered)

		if err := <-release; err != nil {
			return err
		}
	}

	h.mu.Lock()
	defer h.mu.Unlock()

	return h.memoryRegistrations.Save(ctx, record)
}

// slowApproval starts an approval whose store write waits. finish lets the
// write end with the given error and returns what the approval answered.
func slowApproval(t *testing.T, registry *registrar, store *heldSave, code string) (finish func(error) error) {
	t.Helper()

	entered, release := store.hold()
	answered := make(chan error, 1)

	go func() {
		_, err := registry.Approve(t.Context(), code, "user:ada")
		answered <- err
	}()

	<-entered

	return func(err error) error {
		release <- err

		return <-answered
	}
}

var errDiskGone = errors.New("the disk is gone")

// The registration a printer has works until the store has the one that
// replaces it.
func TestNothingChangesWhileAnApprovalIsBeingStored(t *testing.T) {
	t.Parallel()

	for name, failure := range map[string]error{"stored": nil, "not stored": errDiskGone} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			store := &heldSave{memoryRegistrations: newMemoryRegistrations()}
			registry := newRegistrar(ModeBoth, 0)
			require.NoError(t, registry.restore(t.Context(), "xbuddy", "printer", store))
			_, token := approvedPrinter(t, registry, "FP-1")
			claim, _, err := registry.begin(t.Context(), Registration{Fingerprint: "FP-1"})
			require.NoError(t, err)

			finish := slowApproval(t, registry, store, claim)

			_, err = registry.authenticate("FP-1", token)
			require.NoError(t, err, "the old token stopped working before the approval was stored")
			_, err = registry.complete(t.Context(), claim)
			require.ErrorIs(t, err, ErrRegistrationPending)

			require.ErrorIs(t, finish(failure), failure)

			_, err = registry.authenticate("FP-1", token)
			require.Equal(t, failure == nil, errors.Is(err, ErrRefused), "the old token answers %v", err)
			_, err = registry.complete(t.Context(), claim)
			require.Equal(t, failure != nil, errors.Is(err, ErrRegistrationPending), "the new code answers %v", err)
			require.Len(t, store.rows, 1)
		})
	}
}

// askDuring starts a registration while an approval is in the store, and gives
// it the time to reach the table before the approval ends.
func askDuring(t *testing.T, registry *registrar, meta Registration) (answer func() (string, error)) {
	t.Helper()

	type answered struct {
		code string
		err  error
	}

	asked := make(chan answered, 1)

	go func() {
		code, _, err := registry.begin(t.Context(), meta)
		asked <- answered{code: code, err: err}
	}()

	time.Sleep(50 * time.Millisecond)

	return func() (string, error) {
		got := <-asked

		return got.code, got.err
	}
}

// In mode fingerprint a printer that registers again is stored again. That must
// not store an approval that then fails, must not undo one that succeeds, and
// must not lose what the printer said.
func TestARetryDoesNotChangeWhatAnApprovalComesTo(t *testing.T) {
	t.Parallel()

	for name, failure := range map[string]error{"stored": nil, "not stored": errDiskGone} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			store := &heldSave{memoryRegistrations: newMemoryRegistrations()}
			registry := newRegistrar(ModeFingerprint, 0)
			require.NoError(t, registry.restore(t.Context(), "xbuddy", "printer", store))
			code, _, err := registry.begin(t.Context(), Registration{Fingerprint: "FP-1", Firmware: "8.0.3"})
			require.NoError(t, err)

			finish := slowApproval(t, registry, store, code)
			answer := askDuring(t, registry, Registration{Fingerprint: "FP-1", Firmware: "9.2.0"})

			require.ErrorIs(t, finish(failure), failure)
			again, err := answer()
			require.NoError(t, err)
			require.Equal(t, code, again)
			require.Equal(t, "9.2.0", store.rows[code].Firmware, "the retry was answered and not stored")

			restarted := newRegistrar(ModeFingerprint, 0)
			require.NoError(t, restarted.restore(t.Context(), "xbuddy", "printer", store))

			for process, table := range map[string]*registrar{"this": registry, "the next": restarted} {
				_, err = table.authenticate("FP-1", "")
				require.Equal(t, failure != nil, errors.Is(err, ErrRefused), "%s process answers %v", process, err)
			}
		})
	}
}

// A printer that asks once more while its code is being approved gets its answer
// after the approval, as if it had asked a moment later.
func TestAskingAgainWaitsForTheApproval(t *testing.T) {
	t.Parallel()

	for name, failure := range map[string]error{"stored": nil, "not stored": errDiskGone} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			store := &heldSave{memoryRegistrations: newMemoryRegistrations()}
			registry := newRegistrar(ModeToken, 0)
			require.NoError(t, registry.restore(t.Context(), "xbuddy", "printer", store))
			code, token := approvedPrinter(t, registry, "FP-1")
			claim, _, err := registry.begin(t.Context(), Registration{Fingerprint: "FP-1"})
			require.NoError(t, err)

			finish := slowApproval(t, registry, store, claim)
			answer := askDuring(t, registry, Registration{Fingerprint: "FP-1"})

			require.ErrorIs(t, finish(failure), failure)
			newest, err := answer()
			require.NoError(t, err)

			waiting := registry.pending()
			require.Len(t, waiting, 1)
			require.Equal(t, newest, waiting[0].Code)

			approved := claim
			if failure != nil {
				approved = code
			}

			require.Len(t, store.rows, 1)
			require.True(t, store.rows[approved].Approved)
			_, err = registry.authenticate("FP-1", token)
			require.Equal(t, failure == nil, errors.Is(err, ErrRefused), "the old token answers %v", err)
		})
	}
}

// Approving a registration again records who did it. An approval that failed
// must not be recorded by the next write about the printer.
func TestASecondApprovalThatFailedIsNotRecordedLater(t *testing.T) {
	t.Parallel()

	store := &failingSave{memoryRegistrations: newMemoryRegistrations()}
	registry := newRegistrar(ModeToken, 0)
	require.NoError(t, registry.restore(t.Context(), "xbuddy", "printer", store))
	code, _, err := registry.begin(t.Context(), Registration{Fingerprint: "FP-1"})
	require.NoError(t, err)
	_, err = registry.Approve(t.Context(), code, "user:ada")
	require.NoError(t, err)

	store.fail = true
	_, err = registry.Approve(t.Context(), code, "user:grace")
	require.ErrorIs(t, err, errDiskGone)

	store.fail = false
	_, err = registry.complete(t.Context(), code)
	require.NoError(t, err)
	require.Equal(t, "user:ada", store.rows[code].AdmittedBy)

	_, err = registry.Approve(t.Context(), code, "user:grace")
	require.NoError(t, err)
	require.Equal(t, "user:grace", store.rows[code].AdmittedBy)
	require.True(t, store.rows[code].Completed)
}

// A token that could not be stored as collected can be collected again, also
// when the printer's registration was approved once more in between.
func TestAFailedCollectionDuringASecondApprovalCanBeRepeated(t *testing.T) {
	t.Parallel()

	store := &heldSave{memoryRegistrations: newMemoryRegistrations()}
	registry := newRegistrar(ModeToken, 0)
	require.NoError(t, registry.restore(t.Context(), "xbuddy", "printer", store))
	code, _, err := registry.begin(t.Context(), Registration{Fingerprint: "FP-1"})
	require.NoError(t, err)
	_, err = registry.Approve(t.Context(), code, "user:ada")
	require.NoError(t, err)

	entered, release := store.hold()
	collected, approved := make(chan error, 1), make(chan error, 1)

	go func() {
		_, completeErr := registry.complete(t.Context(), code)
		collected <- completeErr
	}()

	<-entered

	go func() {
		_, approveErr := registry.Approve(t.Context(), code, "user:grace")
		approved <- approveErr
	}()

	time.Sleep(50 * time.Millisecond)

	release <- errDiskGone

	require.ErrorIs(t, <-collected, errDiskGone)
	require.NoError(t, <-approved)
	require.False(t, store.rows[code].Completed, "a restart would refuse the code the printer still holds")
	require.Equal(t, "user:grace", store.rows[code].AdmittedBy)

	_, err = registry.complete(t.Context(), code)
	require.NoError(t, err)
}

// An approval that takes longer than the time a failed collection has to store
// its outcome does not cost the printer its code.
func TestAFailedCollectionOutlastsASlowApproval(t *testing.T) {
	t.Parallel()

	for name, failure := range map[string]error{"stored": nil, "not stored": errDiskGone} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			synctest.Test(t, func(t *testing.T) {
				store := &heldSave{memoryRegistrations: newMemoryRegistrations()}
				registry := newRegistrar(ModeToken, 0)
				require.NoError(t, registry.restore(t.Context(), "xbuddy", "printer", store))
				code, _, err := registry.begin(t.Context(), Registration{Fingerprint: "FP-1"})
				require.NoError(t, err)
				_, err = registry.Approve(t.Context(), code, "user:ada")
				require.NoError(t, err)

				_, failCollection := store.hold()
				collected, approved := make(chan error, 1), make(chan error, 1)

				go func() {
					_, completeErr := registry.complete(t.Context(), code)
					collected <- completeErr
				}()

				synctest.Wait()

				_, endApproval := store.hold()

				go func() {
					_, approveErr := registry.Approve(t.Context(), code, "user:grace")
					approved <- approveErr
				}()

				synctest.Wait()

				failCollection <- errDiskGone

				time.Sleep(2 * completionRollbackTimeout)

				endApproval <- failure

				require.ErrorIs(t, <-approved, failure)
				require.ErrorIs(t, <-collected, errDiskGone)
				require.False(t, store.rows[code].Completed)

				_, err = registry.complete(t.Context(), code)
				require.NoError(t, err, "the printer lost its code to a slow approval")
			})
		})
	}
}

// A printer removed while its new code is being approved is gone, whatever the
// store answers to the approval.
func TestARemovalDuringAnApprovalLeavesNoRow(t *testing.T) {
	t.Parallel()

	for name, failure := range map[string]error{"stored": nil, "not stored": errDiskGone} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			store := &heldSave{memoryRegistrations: newMemoryRegistrations()}
			registry := newRegistrar(ModeToken, 0)
			require.NoError(t, registry.restore(t.Context(), "xbuddy", "printer", store))
			_, token := approvedPrinter(t, registry, "FP-1")
			claim, _, err := registry.begin(t.Context(), Registration{Fingerprint: "FP-1"})
			require.NoError(t, err)

			finish := slowApproval(t, registry, store, claim)
			removed := make(chan error, 1)

			go func() {
				removed <- registry.forgetDevice(t.Context(), "FP-1", time.Now().Add(time.Second))
			}()

			time.Sleep(50 * time.Millisecond)
			require.ErrorIs(t, finish(failure), failure)
			require.NoError(t, <-removed)

			require.Empty(t, store.rows, "a restart would bring the removed printer back")
			require.Empty(t, registry.byCode)
			_, err = registry.authenticate("FP-1", token)
			require.ErrorIs(t, err, ErrRefused)
		})
	}
}

// A full table does not drop the registration an operator is approving.
func TestARegistrationBeingApprovedIsNotDroppedForAnother(t *testing.T) {
	t.Parallel()

	store := &heldSave{memoryRegistrations: newMemoryRegistrations()}
	registry := newRegistrar(ModeToken, 1)
	require.NoError(t, registry.restore(t.Context(), "xbuddy", "printer", store))
	code, _, err := registry.begin(t.Context(), Registration{Fingerprint: "FP-1"})
	require.NoError(t, err)

	finish := slowApproval(t, registry, store, code)

	_, _, err = registry.begin(t.Context(), Registration{Fingerprint: "FP-2"})
	require.ErrorIs(t, err, ErrRegistrationsFull)

	require.NoError(t, finish(nil))
	_, err = registry.complete(t.Context(), code)
	require.NoError(t, err)
}

// An approval that gave up its wait for the write in front of it must not let
// the next approval overtake that write. The older row would then land last and
// replace the approved one, and a restart would bring the old token back.
func TestACancelledApprovalDoesNotLetTheNextOneOvertake(t *testing.T) {
	t.Parallel()

	store := &heldSave{memoryRegistrations: newMemoryRegistrations()}
	registry := newRegistrar(ModeToken, 0)
	require.NoError(t, registry.restore(t.Context(), "xbuddy", "printer", store))

	code, _, err := registry.begin(t.Context(), Registration{Fingerprint: "FP-1"})
	require.NoError(t, err)
	_, err = registry.Approve(t.Context(), code, "user:ada")
	require.NoError(t, err)
	claim, _, err := registry.begin(t.Context(), Registration{Fingerprint: "FP-1"})
	require.NoError(t, err)

	entered, release := store.hold()
	collected, approved := make(chan error, 1), make(chan error, 1)

	go func() {
		_, completeErr := registry.complete(t.Context(), code)
		collected <- completeErr
	}()

	<-entered

	cancelled, cancel := context.WithCancel(t.Context())
	cancel()

	_, err = registry.Approve(cancelled, claim, "user:ada")
	require.ErrorIs(t, err, context.Canceled)

	go func() {
		_, approveErr := registry.Approve(t.Context(), claim, "user:ada")
		approved <- approveErr
	}()

	select {
	case <-approved:
		t.Error("the approval was stored before the write in front of it")
	case <-time.After(50 * time.Millisecond):
	}

	release <- nil

	require.NoError(t, <-collected)

	if !t.Failed() {
		require.NoError(t, <-approved)
	}

	require.Len(t, store.rows, 1)
	require.Contains(t, store.rows, claim, "the older row replaced the approved one")
}

// A printer that asks again while its first code waits shows only "Server
// error". The log says what an operator can do about it, once a minute, and
// does not have the full fingerprint.
func TestARefusedRegistrationIsLoggedOnceAMinute(t *testing.T) {
	t.Parallel()

	const fingerprint = "C2UV69LUJ3KIRTJFNK6FFU1AON1SGF4R2TFMBFEPUVVMOF4TDO"

	var logged bytes.Buffer

	driver := NewDriver(ModeToken, 4, 0, "", slog.New(slog.NewTextHandler(&logged, nil)))
	handler, err := driver.Handler(connectorapitest.NewHost(driver.Baseline()))
	require.NoError(t, err)

	statuses := make([]int, 0, 3)

	for range 3 {
		body := `{"sn":"SN-1","fingerprint":"` + fingerprint + `","printer_type":"7.1.0","firmware":"9.2.0"}`
		request := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/p/register", strings.NewReader(body))
		answer := httptest.NewRecorder()
		handler.ServeHTTP(answer, request)

		statuses = append(statuses, answer.Code)
	}

	require.Equal(t, []int{http.StatusOK, http.StatusForbidden, http.StatusForbidden}, statuses)
	require.Equal(t, 1, strings.Count(logged.String(), refusedRegistration), logged.String())
	require.Contains(t, logged.String(), fingerprint[:fingerprintHeaderLength])
	require.NotContains(t, logged.String(), fingerprint)
}
