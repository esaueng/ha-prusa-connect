package httpfault

import (
	"net/http"

	"github.com/prusa3d/prusa-connect/sdk/fault"
)

// paramNameDeviceID is the printer a firmware update code is about. The codes
// also fill in reason and version, declared with the other param names.
const paramNameDeviceID = "device_id"

// The codes a firmware update returns. None of them means the printer was
// flashed: each one is returned before the flash command is sent.
var (
	firmwareUpdatesOff = fault.Register(
		fault.DomainPrinter(), "FIRMWARE_UPDATES_OFF", http.StatusConflict, fault.Document(
			"Firmware updates are off on this server",
			"Turn core.firmware_updates on, or put the firmware file on the printer from the Files tab "+
				"and flash it there.",
			fault.RetryNever,
			fault.ShowDetail,
		))

	firmwareUpdateUnavailable = fault.Register(
		fault.DomainPrinter(), "FIRMWARE_UPDATE_UNAVAILABLE", http.StatusConflict, fault.Document(
			"No newer official firmware can be installed on this printer",
			"Read the printer's firmware offer: reason says why there is none. The printer may "+
				"already run the newest build, or its build is installed by hand.",
			fault.RetryNever,
			fault.ShowDetail,
			paramNameDeviceID, paramNameReason,
		))

	firmwareOfferChanged = fault.Register(
		fault.DomainPrinter(), "FIRMWARE_OFFER_CHANGED", http.StatusConflict, fault.Document(
			"The firmware build is no longer the one that was offered",
			"Nothing was installed. Read the offer again, check the version it names and confirm "+
				"that one.",
			fault.RetryAllowed,
			fault.ShowDetail,
			paramNameDeviceID, paramNameVersion,
		))

	firmwareUpdateRunning = fault.Register(
		fault.DomainPrinter(), "FIRMWARE_UPDATE_RUNNING", http.StatusConflict, fault.Document(
			"A firmware update for this printer is already running",
			"Wait for the running update to end. The printer restarts when it is flashed.",
			fault.RetryAllowed,
			fault.ShowDetail,
			paramNameDeviceID,
		))

	firmwareNotLanded = fault.Register(
		fault.DomainPrinter(), "FIRMWARE_NOT_LANDED", http.StatusConflict, fault.Document(
			"The printer did not confirm the firmware file, so it was not flashed",
			"The file was sent, but the printer did not report it whole and in place, or another "+
				"file replaced it before the flash. Nothing was installed. Close the file's preview on "+
				"the printer's screen and update again, or flash the file from the printer.",
			fault.RetryAllowed,
			fault.ShowDetail,
			paramNameDeviceID, paramNameVersion,
		))

	firmwareDownloadFailed = fault.Register(
		fault.DomainPrinter(), "FIRMWARE_DOWNLOAD_FAILED", http.StatusBadGateway, fault.Document(
			"The firmware could not be downloaded, or the file did not pass its check",
			"Nothing was installed and nothing was put on the printer. Check that this server can "+
				"reach github.com and try again. A file whose length or SHA-256 is wrong is deleted.",
			fault.RetryAllowed,
			fault.ShowDetail,
			paramNameDeviceID, paramNameVersion,
		))
)

// FirmwareUpdatesOff refuses a firmware route on a server that has the
// feature off.
func FirmwareUpdatesOff() *fault.Fault {
	return firmwareUpdatesOff.New("core.firmware_updates is off")
}

// FirmwareUpdateUnavailable refuses an update when the offer names no newer build.
func FirmwareUpdateUnavailable(deviceID, reason string) *fault.Fault {
	return firmwareUpdateUnavailable.New("no newer official firmware can be installed: "+reason).
		With(fault.StringParam(paramNameDeviceID, deviceID), fault.StringParam(paramNameReason, reason))
}

// FirmwareOfferChanged refuses an update whose version or digest is not the
// build the catalogue names now.
func FirmwareOfferChanged(deviceID, version string) *fault.Fault {
	return firmwareOfferChanged.New("the offered build is now "+version).
		With(fault.StringParam(paramNameDeviceID, deviceID), fault.StringParam(paramNameVersion, version))
}

// FirmwareUpdateRunning refuses a second update of one printer.
func FirmwareUpdateRunning(deviceID string) *fault.Fault {
	return firmwareUpdateRunning.New("a firmware update for this printer is already running").
		With(fault.StringParam(paramNameDeviceID, deviceID))
}

// FirmwareNotLanded refuses the flash of a file the printer did not confirm
// as the one that was sent.
func FirmwareNotLanded(deviceID, version, detail string) *fault.Fault {
	return firmwareNotLanded.New(detail).
		With(fault.StringParam(paramNameDeviceID, deviceID), fault.StringParam(paramNameVersion, version))
}

// FirmwareDownloadFailed reports a download that failed or did not verify.
// The detail is safe to show: it names the size or the digest, never a path.
func FirmwareDownloadFailed(deviceID, version, detail string) *fault.Fault {
	return firmwareDownloadFailed.New(detail).
		With(fault.StringParam(paramNameDeviceID, deviceID), fault.StringParam(paramNameVersion, version))
}

// CodeFirmwareUpdatesOff names the code FirmwareUpdatesOff returns.
func CodeFirmwareUpdatesOff() fault.Code { return firmwareUpdatesOff.Code() }

// CodeFirmwareUpdateUnavailable names the code FirmwareUpdateUnavailable returns.
func CodeFirmwareUpdateUnavailable() fault.Code { return firmwareUpdateUnavailable.Code() }

// CodeFirmwareOfferChanged names the code FirmwareOfferChanged returns.
func CodeFirmwareOfferChanged() fault.Code { return firmwareOfferChanged.Code() }

// CodeFirmwareUpdateRunning names the code FirmwareUpdateRunning returns.
func CodeFirmwareUpdateRunning() fault.Code { return firmwareUpdateRunning.Code() }

// CodeFirmwareNotLanded names the code FirmwareNotLanded returns.
func CodeFirmwareNotLanded() fault.Code { return firmwareNotLanded.Code() }

// CodeFirmwareDownloadFailed names the code FirmwareDownloadFailed returns.
func CodeFirmwareDownloadFailed() fault.Code { return firmwareDownloadFailed.Code() }
