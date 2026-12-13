package httpapi

// The CoreOne build the firmware examples name, with the digest GitHub
// publishes for it.
const (
	exampleFirmwareName = "COREONE_COREONE+GEN2_firmware_8.0.3.bbf"
	exampleFirmwareSHA  = "9b35184fc11f4a8d9457bf4d7898d932f7b883bd480a8c3081e787db55727c3a"
	exampleFirmwareSize = 3_647_124
)

// firmwareExamples are the worked examples for a printer's firmware update. A
// CoreOne two releases behind is offered the newest build and installs it.
func firmwareExamples() map[string]operationExample {
	return map[string]operationExample{
		"get-device-firmware": {Response: FirmwareOffer{
			Model: exampleModel, Current: examplePrinterFW, Status: FirmwareAvailable,
			Latest: &FirmwareImage{
				Version: "8.0.3", Name: exampleFirmwareName, Size: exampleFirmwareSize,
				SHA256:      exampleFirmwareSHA,
				ReleaseURL:  "https://github.com/prusa3d/Prusa-Firmware-Buddy/releases/tag/v8.0.3",
				PublishedAt: exampleWrittenEarly,
			},
		}},

		"update-device-firmware": {
			Request: FirmwareUpdateRequest{Version: "8.0.3", SHA256: exampleFirmwareSHA},
			Response: FirmwareUpdateResult{
				Version: "8.0.3", Path: "usb/" + exampleFirmwareName,
				Transfer: DeviceTransfer{
					TransferID: exampleTransferID, Source: exampleFirmwareName,
					Path: "usb/" + exampleFirmwareName, BytesTotal: exampleFirmwareSize,
					BytesSent: exampleFirmwareSize, State: "done",
					StartedAt: exampleWritten, EndedAt: &exampleSent,
				},
				Flash: PrinterResult{OK: true, CommandID: "01K4C9YF3T0XN9WQ8CJ4A2M7RD"},
			},
		},
	}
}
