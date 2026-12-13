package config

// DefaultFirmwareUpdates turns the firmware update offer on. It reads the
// release list only when a person opens a printer's firmware, so a server with
// no internet access shows the list as unreachable and goes on working.
const DefaultFirmwareUpdates = true
