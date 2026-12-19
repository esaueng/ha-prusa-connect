package app

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/prusa3d/prusa-connect/internal/authz"
	"github.com/prusa3d/prusa-connect/internal/printer/capability"
	"github.com/prusa3d/prusa-connect/internal/printer/firmware"
	"github.com/prusa3d/prusa-connect/internal/printer/profile"
	"github.com/prusa3d/prusa-connect/internal/transport/http/httpapi"
	"github.com/prusa3d/prusa-connect/internal/transport/http/httpfault"
	"github.com/prusa3d/prusa-connect/sdk/connectorapi"
)

const (
	firmwareBuild   = "MK4_MK4S_MK3.9_MK3.9S_firmware_8.0.3.bbf"
	firmwareOnStick = "usb/" + firmwareBuild
	firmwareURLPath = "/" + firmware.DefaultRepository + "/releases/download/v8.0.3/" + firmwareBuild
	// firmwareOwner owns the printer, which is what reaches the marked flash
	// verb without a grant naming it.
	firmwareOwner = "user:printer-owner"
)

// firmwareBytes stands in for the build GitHub serves.
var firmwareBytes = []byte("an official MK4 build")

// releaseServer is GitHub's API and download host on one local HTTPS server.
// served counts the downloads, and body is what a download answers. A
// download waits for stall, when it is set, before it answers.
type releaseServer struct {
	server *httptest.Server
	served atomic.Int32
	body   atomic.Pointer[[]byte]
	stall  atomic.Pointer[chan struct{}]
}

func newReleaseServer(t *testing.T) *releaseServer {
	t.Helper()

	r := &releaseServer{}
	r.body.Store(&firmwareBytes)

	sum := sha256.Sum256(firmwareBytes)

	releases := func(w http.ResponseWriter) {
		_ = json.NewEncoder(w).Encode([]map[string]any{{
			"tag_name": "v8.0.3",
			"html_url": "https://github.com/prusa3d/Prusa-Firmware-Buddy/releases/tag/v8.0.3",
			"assets": []map[string]any{{
				"name":                 firmwareBuild,
				"size":                 len(firmwareBytes),
				"digest":               "sha256:" + hex.EncodeToString(sum[:]),
				"browser_download_url": r.server.URL + firmwareURLPath,
			}},
		}})
	}

	r.server = httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		switch req.URL.Path {
		case "/repos/" + firmware.DefaultRepository + "/releases":
			releases(w)
		case firmwareURLPath:
			r.served.Add(1)

			if stall := r.stall.Load(); stall != nil {
				select {
				case <-*stall:
				case <-req.Context().Done():
					return
				}
			}

			_, _ = w.Write(*r.body.Load())
		default:
			http.NotFound(w, req)
		}
	}))
	t.Cleanup(r.server.Close)

	return r
}

func (r *releaseServer) catalogue(t *testing.T) *firmware.Catalogue {
	t.Helper()

	parsed, err := url.Parse(r.server.URL)
	require.NoError(t, err)

	return &firmware.Catalogue{API: r.server.URL, Client: r.server.Client(), Hosts: []string{parsed.Hostname()}}
}

// firmwareRig is one MK4 on 6.2.0 whose driver can flash, and the update
// service pointed at a local release server.
type firmwareRig struct {
	stickRig

	updates  *firmwareUpdates
	releases *releaseServer
}

func newFirmwareRig(t *testing.T, running string) firmwareRig {
	t.Helper()

	graph := newGraph(t)
	plane := planeOn(t, graph)

	baseline := connectorapi.Set{
		connectorapi.VerbSendInfo:     {Flag: true},
		connectorapi.VerbSendFileInfo: {Flag: true},
		connectorapi.VerbDeleteFile:   {Flag: true},
		connectorapi.VerbFileUpload:   {Flag: true},
		flashVerb:                     {Flag: true},
		flashVerb + "#path":           {Flag: true, Kind: connectorapi.KindString},
	}

	host := plane.Arrivals("test", baseline, capability.NewResolver(profile.Registry{}, discard()), "")

	session := newStickSession("SIM-FIRMWARE")
	session.identity.Firmware = connectorapi.NewFirmwareLabel(running)

	_, err := host.Admit(t.Context(), session.identity)
	require.NoError(t, err)
	require.NoError(t, host.Arrived(t.Context(), session))
	t.Cleanup(func() { close(session.patches) })

	id := plane.idOf(session.identity)

	for _, row := range []struct {
		relation authz.Relation
		subject  string
	}{{authz.RelOperator, operator}, {authz.RelManager, manager}, {authz.RelOwner, firmwareOwner}} {
		require.NoError(t, graph.Write(t.Context(), tuple(t, authz.TypeDevice, id, row.relation, row.subject)))
	}

	releases := newReleaseServer(t)
	updates := newFirmwareUpdates(plane, t.TempDir(), discard())
	updates.catalogue = releases.catalogue(t)

	return firmwareRig{
		stickRig: stickRig{plane: plane, session: session, id: id, owner: firmwareOwner},
		updates:  updates, releases: releases,
	}
}

func (r firmwareRig) confirmed() httpapi.FirmwareUpdateRequest {
	sum := sha256.Sum256(firmwareBytes)

	return httpapi.FirmwareUpdateRequest{Version: "8.0.3", SHA256: hex.EncodeToString(sum[:])}
}

// flashes is every flash command the printer was given.
func (r firmwareRig) flashes() []connectorapi.Command {
	var flashed []connectorapi.Command

	for _, command := range r.session.given() {
		if command.Verb == flashVerb {
			flashed = append(flashed, command)
		}
	}

	return flashed
}

func TestTheOfferNamesTheNewestBuildForThePrintersModel(t *testing.T) {
	t.Parallel()

	rig := newFirmwareRig(t, "6.2.0+8888")

	offer, err := rig.updates.FirmwareOffer(t.Context(), rig.owner, rig.id)
	require.NoError(t, err)

	require.Equal(t, httpapi.FirmwareAvailable, offer.Status)
	require.Equal(t, "MK4", offer.Model)
	require.Equal(t, "6.2.0+8888", offer.Current)
	require.NotNil(t, offer.Latest)
	require.Equal(t, "8.0.3", offer.Latest.Version)
	require.Equal(t, firmwareBuild, offer.Latest.Name)
	require.Equal(t, rig.confirmed().SHA256, offer.Latest.SHA256)
	require.Zero(t, rig.releases.served.Load(), "reading the offer downloaded the build")
}

func TestAPrinterOnTheNewestBuildIsOfferedNothing(t *testing.T) {
	t.Parallel()

	for _, running := range []string{"8.0.3", "9.0.0"} {
		t.Run(running, func(t *testing.T) {
			t.Parallel()

			rig := newFirmwareRig(t, running)

			offer, err := rig.updates.FirmwareOffer(t.Context(), rig.owner, rig.id)
			require.NoError(t, err)
			require.Equal(t, httpapi.FirmwareCurrent, offer.Status)

			_, err = rig.updates.UpdateFirmware(t.Context(), rig.owner, rig.id, rig.confirmed())
			requireCode(t, err, httpfault.CodeFirmwareUpdateUnavailable())
			require.Empty(t, rig.session.sends())
			require.Empty(t, rig.flashes())
		})
	}
}

func TestAnUnreadableVersionIsNeverUpdated(t *testing.T) {
	t.Parallel()

	rig := newFirmwareRig(t, "unknown")

	offer, err := rig.updates.FirmwareOffer(t.Context(), rig.owner, rig.id)
	require.NoError(t, err)
	require.Equal(t, httpapi.FirmwareUnavailable, offer.Status)
	require.Equal(t, reasonUnreadableVersion, offer.Reason)

	_, err = rig.updates.UpdateFirmware(t.Context(), rig.owner, rig.id, rig.confirmed())
	requireCode(t, err, httpfault.CodeFirmwareUpdateUnavailable())
	require.Empty(t, rig.flashes())
}

func TestAConfirmedUpdatePutsTheBuildOnTheStickAndFlashesIt(t *testing.T) {
	t.Parallel()

	rig := newFirmwareRig(t, "6.2.0")

	result, err := rig.updates.UpdateFirmware(t.Context(), rig.owner, rig.id, rig.confirmed())
	require.NoError(t, err)

	require.Equal(t, "8.0.3", result.Version)
	require.Equal(t, firmwareOnStick, result.Path)
	require.True(t, result.Flash.OK)
	require.Equal(t, []string{firmwareOnStick}, rig.session.sends())

	flashed := rig.flashes()
	require.Len(t, flashed, 1)
	require.Equal(t, firmwareOnStick, flashed[0].Args["path"])

	// The file goes to the printer before the flash, never after it.
	given := rig.session.given()
	require.Equal(t, connectorapi.Capability(flashVerb), given[len(given)-1].Verb)
}

// Who may flash a printer is who may update it, in both directions. An
// operator lacks the class, a manager holds the class and not the marked verb,
// and a stranger reaches nothing. Each is refused before anything is downloaded.
func TestOnlyWhoMayFlashMayUpdate(t *testing.T) {
	t.Parallel()

	rig := newFirmwareRig(t, "6.2.0")

	for _, principal := range []string{operator, manager, "user:stranger"} {
		_, err := rig.updates.FirmwareOffer(t.Context(), principal, rig.id)
		require.Errorf(t, err, "%s read the offer", principal)

		_, err = rig.updates.UpdateFirmware(t.Context(), principal, rig.id, rig.confirmed())
		require.Errorf(t, err, "%s updated the printer", principal)
	}

	_, err := rig.updates.UpdateFirmware(t.Context(), manager, rig.id, rig.confirmed())
	requireCode(t, err, authz.CodeAccessDenied())

	require.Zero(t, rig.releases.served.Load())
	require.Empty(t, rig.session.sends())
	require.Empty(t, rig.flashes())

	_, err = rig.updates.FirmwareOffer(t.Context(), rig.owner, rig.id)
	require.NoError(t, err)
}

func TestAnUpdateOfAnotherBuildThanTheOfferIsRefused(t *testing.T) {
	t.Parallel()

	rig := newFirmwareRig(t, "6.2.0")

	cases := map[string]httpapi.FirmwareUpdateRequest{
		"another version": {Version: "8.0.4", SHA256: rig.confirmed().SHA256},
		"another digest":  {Version: "8.0.3", SHA256: hex.EncodeToString(make([]byte, sha256.Size))},
	}

	for name, request := range cases {
		_, err := rig.updates.UpdateFirmware(t.Context(), rig.owner, rig.id, request)
		requireCode(t, err, httpfault.CodeFirmwareOfferChanged())
		require.Emptyf(t, rig.session.sends(), "%s reached the printer", name)
	}

	require.Zero(t, rig.releases.served.Load())
	require.Empty(t, rig.flashes())
}

func TestABuildThatFailsItsCheckNeverReachesThePrinter(t *testing.T) {
	t.Parallel()

	rig := newFirmwareRig(t, "6.2.0")

	tampered := []byte("an official MK4 bui1d")
	rig.releases.body.Store(&tampered)

	_, err := rig.updates.UpdateFirmware(t.Context(), rig.owner, rig.id, rig.confirmed())
	requireCode(t, err, httpfault.CodeFirmwareDownloadFailed())

	require.Equal(t, int32(1), rig.releases.served.Load())
	require.Empty(t, rig.session.sends())
	require.Empty(t, rig.flashes())
}

// A person who leaves while the file is on its way did not see the printer
// about to restart. The file still lands, and nothing is flashed.
func TestACallerWhoLeavesBeforeTheFileLandsFlashesNothing(t *testing.T) {
	t.Parallel()

	rig := newFirmwareRig(t, "6.2.0")

	hold := make(chan struct{})
	rig.session.mu.Lock()
	rig.session.hold = hold
	rig.session.mu.Unlock()

	ctx, leave := context.WithCancel(t.Context())

	answered := make(chan error, 1)

	go func() {
		_, err := rig.updates.UpdateFirmware(ctx, rig.owner, rig.id, rig.confirmed())
		answered <- err
	}()

	// The caller leaves once the file is on its way to the printer, which
	// holds it there. A download that has been served has not always arrived.
	require.Eventually(t, func() bool {
		return len(rig.plane.transfers.running("device:"+rig.id)) == 1
	}, 5*time.Second, 5*time.Millisecond, "the transfer never started")
	require.Equal(t, int32(1), rig.releases.served.Load())

	leave()
	require.ErrorIs(t, <-answered, context.Canceled)

	// The file is still on its way, so a second update waits for it.
	_, err := rig.updates.UpdateFirmware(t.Context(), rig.owner, rig.id, rig.confirmed())
	requireCode(t, err, httpfault.CodeFirmwareUpdateRunning())

	close(hold)
	require.Eventually(t, func() bool { return len(rig.session.sends()) == 1 },
		5*time.Second, 5*time.Millisecond, "the transfer stopped with the caller")

	require.Empty(t, rig.flashes())

	require.Eventually(t, func() bool {
		if !rig.updates.claim(rig.id) {
			return false
		}

		rig.updates.release(rig.id)

		return true
	}, 5*time.Second, 5*time.Millisecond, "the update stayed claimed after its transfer ended")
}

// A person who leaves while the file is still coming from GitHub is told they
// left, and not that GitHub failed. Nothing reaches the printer, nothing of
// the download is kept, and the printer is free for the next update.
func TestACallerWhoLeavesDuringTheDownloadIsNotToldItFailed(t *testing.T) {
	t.Parallel()

	rig := newFirmwareRig(t, "6.2.0")

	stall := make(chan struct{})
	rig.releases.stall.Store(&stall)
	t.Cleanup(func() { close(stall) })

	ctx, leave := context.WithCancel(t.Context())

	answered := make(chan error, 1)

	go func() {
		_, err := rig.updates.UpdateFirmware(ctx, rig.owner, rig.id, rig.confirmed())
		answered <- err
	}()

	require.Eventually(t, func() bool { return rig.releases.served.Load() == 1 },
		5*time.Second, 5*time.Millisecond, "the download never started")

	leave()
	require.ErrorIs(t, <-answered, context.Canceled)

	require.Empty(t, rig.session.sends())
	require.Empty(t, rig.flashes())

	kept, err := os.ReadDir(rig.updates.dir)
	require.NoError(t, err)
	require.Empty(t, kept, "the stopped download left a file behind")

	require.True(t, rig.updates.claim(rig.id), "the update stayed claimed after the caller left")
	rig.updates.release(rig.id)
}

// Only a download that was cancelled because the caller left is reported as the
// caller leaving. A file that failed its digest check while the caller left,
// and a download a deadline cut short, are reported as failed downloads.
func TestOnlyACancelledCallerTurnsADownloadFailureIntoLeaving(t *testing.T) {
	t.Parallel()

	left, leave := context.WithCancel(t.Context())
	leave()

	expired, expire := context.WithDeadline(t.Context(), time.Unix(0, 0))
	t.Cleanup(expire)

	cancelled := fmt.Errorf("%w: %w", firmware.ErrDownload, context.Canceled)
	mismatched := fmt.Errorf("%w: the SHA-256 does not match", firmware.ErrImage)
	timedOut := fmt.Errorf("%w: %w", firmware.ErrDownload, context.DeadlineExceeded)

	for _, c := range []struct {
		name string
		ctx  context.Context
		err  error
		left bool
	}{
		{"the caller left and the download was cancelled", left, cancelled, true},
		{"the file failed its check as the caller left", left, mismatched, false},
		{"a deadline cut the download short", expired, timedOut, false},
		{"the download was cancelled but the caller is still here", t.Context(), cancelled, false},
	} {
		require.Equal(t, c.left, callerLeftDownload(c.ctx, c.err), c.name)
	}
}

// A printer that took the file but did not confirm it in place, such as one
// holding it in its staging folder, is not flashed.
func TestAFileThePrinterDidNotConfirmIsNotFlashed(t *testing.T) {
	t.Parallel()

	rig := newFirmwareRig(t, "6.2.0")
	rig.session.mu.Lock()
	rig.session.warn = "the printer has not moved the file into place yet"
	rig.session.staged = true
	rig.session.mu.Unlock()

	_, err := rig.updates.UpdateFirmware(t.Context(), rig.owner, rig.id, rig.confirmed())
	requireCode(t, err, httpfault.CodeFirmwareNotLanded())
	require.Equal(t, []string{firmwareOnStick}, rig.session.sends())
	require.Empty(t, rig.flashes())
}

// A transfer that finished with a warning because the driver's own check was
// slow is flashed, once the printer reports the file whole and in place.
func TestATransferWarnedOnlyForASlowCheckIsFlashed(t *testing.T) {
	t.Parallel()

	rig := newFirmwareRig(t, "6.2.0")
	rig.session.mu.Lock()
	rig.session.warn = "the printer did not say whether the file is on its storage"
	rig.session.mu.Unlock()

	result, err := rig.updates.UpdateFirmware(t.Context(), rig.owner, rig.id, rig.confirmed())
	require.NoError(t, err)
	require.True(t, result.Flash.OK)
	require.Len(t, rig.flashes(), 1)
}

// A file put in place of the one sent, between the send and the flash, is not
// flashed: the person confirmed the build that was sent.
func TestAFileReplacedBeforeTheFlashIsNotFlashed(t *testing.T) {
	t.Parallel()

	rig := newFirmwareRig(t, "6.2.0")
	rig.updates.transferred = func() { rig.session.touch(firmwareOnStick) }

	_, err := rig.updates.UpdateFirmware(t.Context(), rig.owner, rig.id, rig.confirmed())
	requireCode(t, err, httpfault.CodeFirmwareNotLanded())
	require.Empty(t, rig.flashes())
}

func TestAPrinterThatRefusesTheFlashIsReported(t *testing.T) {
	t.Parallel()

	rig := newFirmwareRig(t, "6.2.0")
	rig.session.refusing("PRINTER_BUSY")

	result, err := rig.updates.UpdateFirmware(t.Context(), rig.owner, rig.id, rig.confirmed())
	require.NoError(t, err)
	require.False(t, result.Flash.OK)
	require.Equal(t, []string{firmwareOnStick}, rig.session.sends())
}

func TestASecondUpdateOfOnePrinterWaitsForTheFirst(t *testing.T) {
	t.Parallel()

	rig := newFirmwareRig(t, "6.2.0")

	require.True(t, rig.updates.claim(rig.id))

	_, err := rig.updates.UpdateFirmware(t.Context(), rig.owner, rig.id, rig.confirmed())
	requireCode(t, err, httpfault.CodeFirmwareUpdateRunning())

	rig.updates.release(rig.id)

	_, err = rig.updates.UpdateFirmware(t.Context(), rig.owner, rig.id, rig.confirmed())
	require.NoError(t, err)
}

// A printer slow to answer the question before the flash is still flashed,
// once it answers within the budget. The relay's own shorter question gave up,
// so the length is the check.
func TestASlowPrinterIsStillFlashed(t *testing.T) {
	t.Parallel()

	rig := newFirmwareRig(t, "6.2.0")
	rig.session.mu.Lock()
	rig.session.slow = landedAskBudget + time.Second
	rig.session.mu.Unlock()

	result, err := rig.updates.UpdateFirmware(t.Context(), rig.owner, rig.id, rig.confirmed())
	require.NoError(t, err)
	require.True(t, result.Flash.OK)
	require.Len(t, rig.flashes(), 1)
}

// A printer that reports no modification time leaves no record of the copy,
// and the length it reports is the check.
func TestAPrinterThatReportsNoTimeIsStillFlashed(t *testing.T) {
	t.Parallel()

	rig := newFirmwareRig(t, "6.2.0")
	rig.session.mu.Lock()
	rig.session.timeless = true
	rig.session.mu.Unlock()

	result, err := rig.updates.UpdateFirmware(t.Context(), rig.owner, rig.id, rig.confirmed())
	require.NoError(t, err)
	require.True(t, result.Flash.OK)
	require.Len(t, rig.flashes(), 1)
}

// An update that ended frees the printer before it answers, so a retry made
// at once is not refused as running.
func TestARetryRightAfterAnUpdateIsNotRefused(t *testing.T) {
	t.Parallel()

	rig := newFirmwareRig(t, "6.2.0")
	rig.session.refusing("PRINTER_BUSY")

	for range 5 {
		result, err := rig.updates.UpdateFirmware(t.Context(), rig.owner, rig.id, rig.confirmed())
		require.NoError(t, err)
		require.False(t, result.Flash.OK)
	}
}
