package app

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/prusa3d/prusa-connect/internal/app/config"
	"github.com/prusa3d/prusa-connect/internal/authz"
	"github.com/prusa3d/prusa-connect/internal/printer/firmware"
	"github.com/prusa3d/prusa-connect/internal/printer/profile"
	"github.com/prusa3d/prusa-connect/internal/transport/http/httpapi"
	"github.com/prusa3d/prusa-connect/internal/transport/http/httpfault"
	"github.com/prusa3d/prusa-connect/sdk/connectorapi"
)

const (
	// flashVerb is the command a firmware update ends with. Its class and its
	// irreversible marking are what both firmware routes are checked against.
	flashVerb = "core.command.flash"
	// firmwareDir is the folder beside the overlay that holds downloaded
	// firmware files.
	firmwareDir = "printer-firmware"
	// firmwareDrive is the storage M997 flashes from. The file goes to its top
	// folder, because M997 reads nothing else.
	firmwareDrive = "usb/"
	// firmwareLandedBudget bounds the question that confirms the file before
	// the flash. It is longer than a send's, because a slow answer here
	// refuses an update the person confirmed, where a send only skips a row.
	firmwareLandedBudget = 15 * time.Second

	// The reasons the offer adds to the ones the firmware package names.
	reasonUnreadableVersion = "unreadable_version"
	reasonUnreachable       = "catalogue_unreachable"
	reasonNotSupported      = "not_supported"
	reasonCurrent           = "current"
)

// firmwareUpdates installs the official firmware build on a printer, as one
// action a person confirms. See ADR-20261213-tre.
//
// It adds no permission of its own. Both routes take what the flash command
// takes, and every step is the step a person could take by hand: the transfer
// goes through relay and the flash through Command, each with its own checks.
type firmwareUpdates struct {
	fleet     *devices
	catalogue *firmware.Catalogue
	dir       string
	log       *slog.Logger

	mu      sync.Mutex
	running map[string]bool

	// transferred, when set, runs once the file has landed and before it is
	// checked again. Tests replace the printer's file there.
	transferred func()
}

func newFirmwareUpdates(fleet *devices, dir string, logger *slog.Logger) *firmwareUpdates {
	return &firmwareUpdates{
		fleet: fleet, catalogue: &firmware.Catalogue{}, dir: dir, log: logger,
		running: map[string]bool{},
	}
}

// FirmwareOffer says which build the printer would be updated to.
func (f *firmwareUpdates) FirmwareOffer(
	ctx context.Context, principal string, id string,
) (httpapi.FirmwareOffer, error) {
	entry, err := f.reachFlash(ctx, principal, id)
	if err != nil {
		return httpapi.FirmwareOffer{}, err
	}

	offer, _ := f.offer(ctx, entry)

	return offer, nil
}

// UpdateFirmware installs the build the person confirmed. The steps run in
// this order, and each one that fails stops the update before the printer is
// flashed:
//
//  1. the caller holds what the flash command takes, and no other update of
//     this printer is running;
//  2. the offer still names a newer build, with the version and the SHA-256
//     the person confirmed;
//  3. the file is downloaded and its length and SHA-256 match;
//  4. the file lands at the top of the printer's USB drive;
//  5. the caller is still waiting, and the flash goes through Command, which
//     checks the permission again and refuses a printer that is printing.
func (f *firmwareUpdates) UpdateFirmware(
	ctx context.Context, principal string, id string, request httpapi.FirmwareUpdateRequest,
) (httpapi.FirmwareUpdateResult, error) {
	entry, err := f.reachFlash(ctx, principal, id)
	if err != nil {
		return httpapi.FirmwareUpdateResult{}, err
	}

	if !f.claim(id) {
		return httpapi.FirmwareUpdateResult{}, httpfault.FirmwareUpdateRunning(id)
	}

	// The claim lasts as long as the transfer, which outlives a caller who
	// leaves, so a second update cannot start while the first file moves.
	var relaying chan struct{}

	defer func() {
		if relaying == nil {
			f.release(id)

			return
		}

		// A transfer that ended is released now, so a retry right after the
		// answer finds the printer free.
		select {
		case <-relaying:
			f.release(id)
		default:
			go func() {
				<-relaying
				f.release(id)
			}()
		}
	}()

	offer, image := f.offer(ctx, entry)
	if offer.Status != httpapi.FirmwareAvailable {
		reason := offer.Reason
		if offer.Status == httpapi.FirmwareCurrent {
			reason = reasonCurrent
		}

		return httpapi.FirmwareUpdateResult{}, httpfault.FirmwareUpdateUnavailable(id, reason)
	}

	if image.Version != request.Version || image.SHA256 != request.SHA256 {
		return httpapi.FirmwareUpdateResult{}, httpfault.FirmwareOfferChanged(id, image.Version)
	}

	path, err := f.catalogue.Fetch(ctx, image, f.dir)
	if err != nil {
		// A person who left while the file was coming from GitHub is told so,
		// and not that GitHub failed: the download stopped because they left.
		if callerLeftDownload(ctx, err) {
			return httpapi.FirmwareUpdateResult{}, fmt.Errorf("the caller left during the download: %w", ctx.Err())
		}

		f.log.WarnContext(ctx, "a firmware download failed",
			"device_id", id, "version", image.Version, "error", err.Error())

		return httpapi.FirmwareUpdateResult{}, httpfault.FirmwareDownloadFailed(id, image.Version, downloadDetail(err))
	}

	upload := httpapi.DeviceUpload{Source: image.Name, Path: firmwareDrive + image.Name, Replace: true}
	content := imageFile{path: path, size: image.Size, sha256: image.SHA256}

	// The transfer outlives a caller who leaves, as every send does, so the
	// printer is not left with half a file. The flash does not.
	// A record left by an earlier send to this name is no evidence about this
	// one, so the check before the flash reads only what this send records.
	f.fleet.copies.forget(id, upload.Path)

	relaying = make(chan struct{})

	transfer, err := outliveCaller(ctx, f.fleet, id, upload.Path,
		func(moving context.Context) (httpapi.DeviceTransfer, error) {
			defer close(relaying)

			return f.fleet.relayContent(moving, principal, entry, id, upload, content, nil, false)
		})
	if err != nil {
		return httpapi.FirmwareUpdateResult{}, err
	}

	// A person who closed the page before the file landed did not see the
	// printer about to restart, so it does not.
	if err = ctx.Err(); err != nil {
		return httpapi.FirmwareUpdateResult{}, fmt.Errorf("the caller left before the flash: %w", err)
	}

	if f.transferred != nil {
		f.transferred()
	}

	// M997 reads the file by its name, so the flash goes ahead only when the
	// printer holds that name whole and the file there is still the one sent.
	if detail := f.landedWhole(ctx, entry, id, upload, content, transfer); detail != "" {
		f.log.WarnContext(ctx, "a firmware file was not flashed", "device_id", id,
			"version", image.Version, "reason", detail)

		return httpapi.FirmwareUpdateResult{}, httpfault.FirmwareNotLanded(id, image.Version, detail)
	}

	flashed, err := f.fleet.Command(ctx, principal, id, httpapi.PrinterCommand{
		Verb: flashVerb, Args: map[string]string{"path": upload.Path},
	})
	if err != nil {
		return httpapi.FirmwareUpdateResult{}, err
	}

	return httpapi.FirmwareUpdateResult{
		Version: image.Version, Path: upload.Path, Transfer: transfer, Flash: flashed,
	}, nil
}

// landedWhole says why the file on the printer is not the one that was sent,
// and is empty when it is. The printer must hold the name at the length sent,
// and not as a read-only entry: that is the payload still in its staging
// folder, which M997 cannot read yet. A warning on the transfer is not itself
// a refusal, because a printer slow to answer the driver's own check finishes
// with one too; the question below has a longer budget. When the send left a
// record of the copy, its length and modification time must still match it,
// so a file put in its place since is refused. A printer that reports no
// modification time leaves no record, and the length is the check.
//
// The printer reads the name once more when it is flashed, and nothing
// between this check and that read can be held. What the printer then flashes
// is still a build it checks against Prusa's signature.
func (f *firmwareUpdates) landedWhole(
	ctx context.Context, entry *device, id string, upload httpapi.DeviceUpload,
	content imageFile, transfer httpapi.DeviceTransfer,
) string {
	asked, done := context.WithTimeout(ctx, firmwareLandedBudget)
	held, found := heldAt(asked, entry, upload.Path)

	done()

	switch {
	case !found && transfer.Warning != "":
		return "the printer did not confirm the file: " + transfer.Warning
	case !found:
		return "the printer did not report the file it was sent"
	case held.ReadOnly:
		return "the printer has not moved the file into place yet"
	case held.Size != content.Size():
		return "the file on the printer is not the length that was sent"
	case f.fleet.copies.recorded(id, upload.Path) &&
		!f.fleet.copies.holds(id, upload, content.Identity(), held):
		return "the file on the printer is not the one that was sent"
	}

	return ""
}

// reachFlash is the check both routes make: the caller holds the flash
// command's class on a printer that is connected, and the verb itself when it
// is marked. A printer whose driver cannot flash is refused as for the command.
func (f *firmwareUpdates) reachFlash(ctx context.Context, principal string, id string) (*device, error) {
	kind, err := f.fleet.kindOf(ctx, id)
	if err != nil {
		return nil, err
	}

	action := authz.ActionForVerb(kind, flashVerb)
	if !action.Valid() {
		// The same answer the command route gives a kind that declares no
		// flash, and behind the read grant for the same reason.
		if _, sightErr := f.fleet.reach(ctx, principal, id, authz.ActionObserve); sightErr != nil {
			return nil, sightErr
		}

		return nil, httpfault.FirmwareUpdateUnavailable(id, reasonNotSupported)
	}

	entry, err := f.fleet.reachLive(ctx, principal, id, action)
	if err != nil {
		return nil, err
	}

	if err = f.fleet.reachesVerb(ctx, principal, id, kind, flashVerb); err != nil {
		return nil, err
	}

	return entry, nil
}

// offer reads the catalogue for one printer. The image is the zero value
// unless the status is available.
func (f *firmwareUpdates) offer(ctx context.Context, entry *device) (httpapi.FirmwareOffer, firmware.Image) {
	resolution := entry.resolution()

	reported, running := resolution.Model, resolution.Firmware
	if reported == "" {
		reported, running = entry.identity.Model, entry.identity.Firmware
	}

	offer := httpapi.FirmwareOffer{Current: firmwareText(running), Status: httpapi.FirmwareUnavailable}

	if !resolution.Capabilities.Has(connectorapi.Capability(flashVerb)) {
		offer.Reason = reasonNotSupported

		return offer, firmware.Image{}
	}

	doc, known := profile.LookupModel(reported)
	if !known {
		offer.Reason = firmware.ReasonUnknownModel

		return offer, firmware.Image{}
	}

	offer.Model = doc.Model

	releases, err := f.catalogue.Releases(ctx)
	if err != nil {
		f.log.WarnContext(ctx, "the firmware release list could not be read", "error", err.Error())

		offer.Reason = reasonUnreachable

		return offer, firmware.Image{}
	}

	image, reason := firmware.Choose(releases, doc.Model)
	if reason != "" {
		offer.Reason = reason

		return offer, firmware.Image{}
	}

	offer.Latest = &httpapi.FirmwareImage{
		Version: image.Version, Name: image.Name, Size: image.Size, SHA256: image.SHA256,
		ReleaseURL: image.ReleaseURL, PublishedAt: image.PublishedAt,
	}

	newer, readable := profile.Supersedes(image.Version, running)

	switch {
	case !readable:
		offer.Reason = reasonUnreadableVersion
	case newer:
		offer.Status = httpapi.FirmwareAvailable

		return offer, image
	default:
		offer.Status = httpapi.FirmwareCurrent
	}

	return offer, firmware.Image{}
}

func (f *firmwareUpdates) claim(id string) bool {
	f.mu.Lock()
	defer f.mu.Unlock()

	if f.running[id] {
		return false
	}

	f.running[id] = true

	return true
}

func (f *firmwareUpdates) release(id string) {
	f.mu.Lock()
	defer f.mu.Unlock()

	delete(f.running, id)
}

// downloadDetail is what a caller is told about a failed download. It names
// the check that failed and never a path on this server.
func downloadDetail(err error) string {
	switch {
	case errors.Is(err, firmware.ErrImage):
		return "the downloaded file's length or SHA-256 is not the one GitHub published, so it was deleted"
	case errors.Is(err, firmware.ErrSource):
		return "the file is not an HTTPS download of the official Prusa firmware repository"
	case errors.Is(err, firmware.ErrDownload):
		return "the file could not be downloaded from GitHub"
	default:
		return "the downloaded file could not be kept on this server"
	}
}

// imageFile is a downloaded firmware file whose SHA-256 was checked, as the
// content of a transfer.
type imageFile struct {
	path   string
	size   int64
	sha256 string
}

func (i imageFile) Size() int64 { return i.size }

// Identity names the build, so a second update with the same file is known
// to be the same file.
func (i imageFile) Identity() string { return "firmware:" + i.sha256 }

func (i imageFile) Open(_ context.Context, offset int64) (io.ReadCloser, error) {
	file, err := os.Open(i.path)
	if err != nil {
		return nil, fmt.Errorf("open the firmware file: %w", err)
	}

	if _, err = file.Seek(offset, io.SeekStart); err != nil {
		_ = file.Close() // read only; the seek error is the one reported.

		return nil, fmt.Errorf("seek the firmware file: %w", err)
	}

	return file, nil
}

// firmwareUpdatesOf is the firmware door the routes are given. It is nil with
// core.firmware_updates off, and the routes then refuse without contacting
// GitHub.
func firmwareUpdatesOf(core config.Core, fleet *devices, logger *slog.Logger) httpapi.FirmwareUpdates {
	if !*core.FirmwareUpdates {
		return nil
	}

	return newFirmwareUpdates(fleet, filepath.Join(filepath.Dir(core.Overlay), firmwareDir), logger)
}

// callerLeftDownload reports whether a failed download stopped only because
// the caller left: the download itself was cancelled, and so was the caller.
// A download that failed for its own reason, such as a file that does not
// match its digest, is reported as a failed download even if the caller left
// at the same moment, and so is one cut short by a deadline, which is a
// download that took too long.
func callerLeftDownload(ctx context.Context, err error) bool {
	return errors.Is(err, context.Canceled) && errors.Is(ctx.Err(), context.Canceled)
}
