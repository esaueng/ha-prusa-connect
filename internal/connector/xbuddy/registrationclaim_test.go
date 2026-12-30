package xbuddy

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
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
		return errors.New("the disk is gone")
	}

	return f.memoryRegistrations.Save(ctx, record)
}

func TestAnApprovalOfAClaimWhoseStoreWriteFailedCanBeRepeated(t *testing.T) {
	t.Parallel()

	store := &failingSave{memoryRegistrations: newMemoryRegistrations()}
	registry := newRegistrar(ModeToken, 0)
	require.NoError(t, registry.restore(t.Context(), "xbuddy", "printer", store))
	approvedPrinter(t, registry, "FP-1")
	claim, _, err := registry.begin(t.Context(), Registration{Fingerprint: "FP-1"})
	require.NoError(t, err)

	store.fail = true
	_, err = registry.Approve(t.Context(), claim, "user:ada")
	require.Error(t, err)

	store.fail = false
	_, err = registry.Approve(t.Context(), claim, "user:ada")
	require.NoError(t, err)
	require.Len(t, store.rows, 1)
	require.True(t, store.rows[claim].Approved)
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
		request := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/p/register",
			strings.NewReader(`{"sn":"SN-1","fingerprint":"`+fingerprint+`","printer_type":"7.1.0","firmware":"9.2.0"}`))
		answer := httptest.NewRecorder()
		handler.ServeHTTP(answer, request)

		statuses = append(statuses, answer.Code)
	}

	require.Equal(t, []int{http.StatusOK, http.StatusForbidden, http.StatusForbidden}, statuses)
	require.Equal(t, 1, strings.Count(logged.String(), refusedRegistration), logged.String())
	require.Contains(t, logged.String(), fingerprint[:fingerprintHeaderLength])
	require.NotContains(t, logged.String(), fingerprint)
}
