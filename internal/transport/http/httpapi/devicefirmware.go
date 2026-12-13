package httpapi

import (
	"context"
	"net/http"
	"time"

	"github.com/danielgtaylor/huma/v2"

	"github.com/prusa3d/prusa-connect/internal/transport/http/httpfault"
)

const deviceFirmwarePath = "/api/v1/devices/{device_id}/firmware"

// The values of FirmwareOffer.Status.
const (
	FirmwareAvailable   = "available"
	FirmwareCurrent     = "current"
	FirmwareUnavailable = "unavailable"
	FirmwareOff         = "off"
)

// FirmwareUpdates finds and installs the official firmware build for a
// printer. Nil answers the offer with status off and the update with
// core.printer/FIRMWARE_UPDATES_OFF.
type FirmwareUpdates interface {
	// FirmwareOffer says which build the printer would be updated to. It takes
	// what the flash command takes, because it is the question asked before
	// one, and it reads the release list from the internet.
	FirmwareOffer(ctx context.Context, principal string, id string) (FirmwareOffer, error)

	// UpdateFirmware downloads the build the caller confirmed, checks it,
	// puts it on the printer's USB drive and flashes it. It returns when the
	// printer has been sent the flash, so ctx bounds the whole update.
	UpdateFirmware(
		ctx context.Context, principal string, id string, request FirmwareUpdateRequest,
	) (FirmwareUpdateResult, error)
}

// FirmwareOffer is what a printer runs and what it would be updated to.
type FirmwareOffer struct {
	Model   string         `json:"model"            doc:"The printer model the build was chosen for, as its profile names it."`
	Current string         `json:"current"          doc:"The firmware version the printer reported, in its own spelling."`
	Status  string         `json:"status"           doc:"available: a newer official build exists. current: the printer runs the newest build or a newer one. unavailable: no build can be offered, and reason says why. off: core.firmware_updates is off on this server."                                                                                                                                                                                                                                                                   enum:"available,current,unavailable,off"`
	Reason  string         `json:"reason,omitempty" doc:"Why no build is offered, when status is unavailable. unknown_model: no official build is known for this model. no_build: no stable release carries a build for it. several_builds: the newest release carries more than one build for it, such as one per language, so it is installed by hand. unreadable_version: the printer's version cannot be compared. catalogue_unreachable: the release list could not be read. not_supported: the printer's driver cannot flash firmware." enum:"unknown_model,no_build,several_builds,unreadable_version,catalogue_unreachable,not_supported"`
	Latest  *FirmwareImage `json:"latest,omitempty" doc:"The newest official build for the model, when one is known."`
}

// FirmwareImage is one official firmware build.
type FirmwareImage struct {
	Version     string    `json:"version"      doc:"The release version, such as 8.0.3."`
	Name        string    `json:"name"         doc:"The file name of the build."`
	Size        int64     `json:"size"         doc:"The file's length in bytes."`
	SHA256      string    `json:"sha256"       doc:"The lowercase hex SHA-256 the download is checked against."`
	ReleaseURL  string    `json:"release_url"  doc:"The release page, with its notes."`
	PublishedAt time.Time `json:"published_at" doc:"When the release was published."`
}

// FirmwareUpdateRequest names the build the person confirmed.
type FirmwareUpdateRequest struct {
	Version string `json:"version" doc:"The version the offer named."                                                           maxLength:"64"`
	SHA256  string `json:"sha256"  doc:"The SHA-256 the offer named. A build that changed since the offer was read is refused." maxLength:"64" minLength:"64" pattern:"^[0-9a-f]{64}$"`
}

// FirmwareUpdateResult is an update the printer has been sent.
type FirmwareUpdateResult struct {
	Version  string         `json:"version"  doc:"The version that was sent to the printer."`
	Path     string         `json:"path"     doc:"Where the build landed on the printer."`
	Transfer DeviceTransfer `json:"transfer" doc:"The transfer of the build to the printer, as it ended."`
	Flash    PrinterResult  `json:"flash"    doc:"What the printer made of the flash command. When ok is false the printer refused it, the file stays on the USB drive and nothing was flashed."`
}

type firmwareOfferOutput struct {
	Body FirmwareOffer
}

type updateFirmwareInput struct {
	DeviceRef

	Body FirmwareUpdateRequest
}

type updateFirmwareOutput struct {
	Body FirmwareUpdateResult
}

func registerDeviceFirmware(api huma.API, updates FirmwareUpdates) {
	register(api, huma.Operation{
		OperationID: "get-device-firmware",
		Method:      http.MethodGet,
		Path:        deviceFirmwarePath,
		Summary:     "Which firmware a printer would be updated to",
		Description: "Reads the official Prusa firmware releases and names the newest stable build " +
			"for the printer's model, and whether it is newer than the firmware the printer reported. " +
			"Only a build whose file names exactly this model, and whose SHA-256 GitHub publishes, is " +
			"named. The release list is read at most once an hour. It takes what core.command.flash " +
			"takes on the printer. With core.firmware_updates off it answers status off and reads nothing.",
		Tags:   []string{"devices"},
		Errors: append([]int{http.StatusConflict}, deviceErrors...),
	}, func(ctx context.Context, in *getDeviceInput) (*firmwareOfferOutput, error) {
		// Off is an answer and not a fault, so a page shows nothing rather than
		// an error. It names nothing about the device, so it needs no check.
		if updates == nil {
			return &firmwareOfferOutput{Body: FirmwareOffer{Status: FirmwareOff}}, nil
		}

		offer, err := updates.FirmwareOffer(ctx, principalFrom(ctx), in.DeviceID)
		if err != nil {
			return nil, err
		}

		return &firmwareOfferOutput{Body: offer}, nil
	})

	register(api, huma.Operation{
		OperationID: "update-device-firmware",
		Method:      http.MethodPost,
		Path:        deviceFirmwarePath,
		Summary:     "Update a printer to the newest official firmware",
		Description: "Installs the build the offer named. The request repeats the version and the " +
			"SHA-256 the person confirmed, and a build that changed since is refused. The server " +
			"downloads the build over HTTPS from GitHub, checks its length and SHA-256, puts it at " +
			"the top of the printer's USB drive and sends core.command.flash. The printer checks " +
			"Prusa's signature on the file and restarts into the new firmware. Only a newer build " +
			"is installed. A printer that is printing refuses the flash, and a caller that stops " +
			"waiting before the file has landed flashes nothing. It takes what core.command.flash " +
			"takes on the printer.",
		Tags:     []string{"devices"},
		Errors:   append([]int{http.StatusBadGateway, http.StatusConflict}, fileErrors...),
		Metadata: streams(),
	}, func(ctx context.Context, in *updateFirmwareInput) (*updateFirmwareOutput, error) {
		if updates == nil {
			return nil, httpfault.FirmwareUpdatesOff()
		}

		// As for a send: the transfer can outlast the request's write deadline.
		if err := liftWriteDeadline(ctx); err != nil {
			return nil, err
		}

		result, err := updates.UpdateFirmware(ctx, principalFrom(ctx), in.DeviceID, in.Body)
		if err != nil {
			return nil, err
		}

		return &updateFirmwareOutput{Body: result}, nil
	})
}
