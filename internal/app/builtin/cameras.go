package builtin

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/prusa3d/prusa-connect/internal/extension/host"
	"github.com/prusa3d/prusa-connect/internal/extension/registry"
	"github.com/prusa3d/prusa-connect/internal/extension/supervised"
	"github.com/prusa3d/prusa-connect/internal/kernel/ref"
	"github.com/prusa3d/prusa-connect/sdk/cameraapi"
	"github.com/prusa3d/prusa-connect/sdk/extension"
)

// printerKey is the one key in a camera's settings block the host reads. It is
// the authorization key, so it is host-owned: a driver that named it would be
// choosing who sees its frames.
const printerKey = "printer"

// HostKeys is the settings of one kind that the host reads and the type does
// not, so a block carrying one is not refused for an undeclared key.
//
// A camera is the only kind with any. Who may see its frames, how often a still
// image is kept and where it is kept are the deployment's decisions, so no
// camera driver declares them. Every other kind returns an empty list.
func HostKeys(kind ref.Kind) []extension.Option {
	if kind != ref.KindCamera {
		return nil
	}

	return []extension.Option{
		{
			Key:     printerKey,
			Type:    extension.OptionString,
			Summary: "The printer this camera watches. A grant on that printer is what lets somebody see the frames.",
		},
		{
			Key:     historyEveryKey,
			Type:    extension.OptionDuration,
			Summary: "How often a still image is kept. No key keeps none.",
		},
		{
			Key:     historyStorageKey,
			Type:    extension.OptionString,
			Default: historyStorageDefault,
			Summary: "The storage instance a kept image is written to.",
		},
		{
			Key:     historyKeepKey,
			Type:    extension.OptionDuration,
			Default: historyKeepDefault.String(),
			Summary: "How long a kept image stays before the server deletes it. 0 keeps every image.",
		},
	}
}

// cameraType is one camera driver as a resource type.
//
// It differs from the sink and identity bridges in one way. A camera's frames
// are authorized by a grant on the printer it watches, so the binding has to
// reach the host. It is read from the settings block here and travels with the
// instance as supervised.Bound, so the reconciler keeps no second copy of the
// declaration.
func cameraType(cameras *cameraapi.Registry, qualified string) (registry.Type, error) {
	registered, err := cameras.Lookup(qualified)
	if err != nil {
		return registry.Type{}, fmt.Errorf("adopt the %s camera: %w", qualified, err)
	}

	return adoptCamera(registered)
}

// adoptCamera declares one camera registration as a resource type. It is split
// from the lookup so a caller holding a registration can adopt it directly.
func adoptCamera(registered cameraapi.Registration) (registry.Type, error) {
	return adopt(ref.KindCamera, registered.Qualified(), registered.Descriptor(),
		func(_ context.Context, _ host.Handle, spec registry.Spec) (supervised.Bound, error) {
			settings, decodeErr := openSettings(spec)
			if decodeErr != nil {
				return supervised.Bound{}, decodeErr
			}

			printer, decodeErr := printerOf(spec, settings)
			if decodeErr != nil {
				return supervised.Bound{}, decodeErr
			}

			camera, buildErr := registered.Build(cameraapi.ProviderSpec{
				ID:      spec.Ref.ID(),
				Type:    spec.Type,
				Printer: printer,
				Config:  settings,
			})
			if buildErr != nil {
				return supervised.Bound{}, buildErr
			}

			return supervised.Bound{Camera: camera, Printer: printer}, nil
		})
}

// printerOf reads the printer this camera watches, and the empty string for one
// that watches none.
//
// A camera that names no printer is legal. A camera has a device row of its
// own, so one bound to nothing carries its own grants and is reachable. A host
// camera over V4L2 and an IP camera have no printer.
//
// A key that is there has to be a string and an identifier. A misspelt binding
// puts the camera under the wrong printer's grants, so it is refused when the
// file is read.
func printerOf(spec registry.Spec, settings map[string]any) (string, error) {
	value, declared := settings[printerKey]
	if !declared {
		return "", nil
	}

	printer, isString := value.(string)
	if !isString {
		return "", fmt.Errorf("%w: %s: config.%s is a %T and a printer id is a string",
			ErrAdapterConfig, spec.Ref, printerKey, value)
	}

	if err := ref.ValidateID(printer); err != nil {
		return "", fmt.Errorf("%w: %s: config.%s: %w", ErrAdapterConfig, spec.Ref, printerKey, err)
	}

	return printer, nil
}

// cameraSettingsOf is printerOf over an encoded block, for a caller validating
// a declaration before anything is constructed.
func cameraSettingsOf(spec registry.Spec) (string, error) {
	settings, err := openSettings(spec)
	if err != nil {
		return "", err
	}

	return printerOf(spec, settings)
}

// CameraPrinter reports the printer a camera declaration binds itself to, and
// the empty string for one that binds itself to none.
//
// It is exported because the binding is the parent edge in the authorization
// graph, and the reconcile that writes that edge runs before anything is
// constructed. The host reads the key for the reason printerKey gives: a driver
// that named it would be choosing who sees its frames.
func CameraPrinter(instance ref.Ref, config json.RawMessage) (string, error) {
	return cameraSettingsOf(registry.Spec{Ref: instance, Config: config})
}

// The host-owned keys a camera's snapshot history is written under. They
// are the host's for the reason printerKey is: what is recorded and where it
// lands are the deployment's decisions, not the driver's.
const (
	historyEveryKey   = "snapshot_every"
	historyStorageKey = "snapshot_storage"
	historyKeepKey    = "snapshot_keep"
)

// historyStorageDefault is the storage a recording is written to when the
// declaration names none. It is the name the shipped configuration gives the
// deployment's own disk, so the common case needs one key.
const historyStorageDefault = "local"

// historyKeepDefault is how long a stored image stays when the declaration does
// not say. Without a limit a recording fills the disk, which is often the one
// the server's database is on. An extension that uses the images takes its copy
// when one is stored, so a week leaves it time to catch up after a stop.
const historyKeepDefault = 7 * 24 * time.Hour

// CameraHistory is the periodic capture one camera declares: how often a still
// image is stored, and which storage instance it is stored in.
//
// The zero value is off, and off is the default. A recording writes to a disk
// for as long as the deployment runs, so an operator switches it on per camera.
type CameraHistory struct {
	// Interval is the gap between two stored snapshots. Zero is off.
	Interval time.Duration
	// Storage is the instance name the images are written into.
	Storage string
}

// On reports whether this declaration asks for a recording at all.
func (h CameraHistory) On() bool { return h.Interval > 0 }

// CameraHistoryOf reads a camera declaration's snapshot history.
//
// It is exported because the recorder that runs the capture is in the host and
// not in the driver.
//
// A cadence that is not a duration is refused. An operator who wrote "10"
// meaning ten seconds has written something Go reads as ten nanoseconds, and a
// recording at that cadence fills the disk.
func CameraHistoryOf(instance ref.Ref, config json.RawMessage) (CameraHistory, error) {
	spec := registry.Spec{Ref: instance, Config: config}

	settings, err := openSettings(spec)
	if err != nil {
		return CameraHistory{}, err
	}

	every, err := historyIntervalOf(spec, settings)
	if err != nil || every <= 0 {
		return CameraHistory{}, err
	}

	storage, err := historyStorageOf(spec, settings)
	if err != nil {
		return CameraHistory{}, err
	}

	return CameraHistory{Interval: every, Storage: storage}, nil
}

// CameraKeep is how long the stored images of one camera stay, and the storage
// they are in.
type CameraKeep struct {
	// For is the age at which an image is deleted. Zero keeps every image.
	For time.Duration
	// Storage is the instance name the images were written into.
	Storage string
}

// CameraKeepOf reads how long a camera declaration keeps its stored images.
//
// It is apart from CameraHistoryOf because the images outlive the recording: a
// camera whose recording was switched off still has some, and they age like any
// others. A value that cannot be read is an error and never the default, so an
// operator who mistyped a long time does not lose what it was meant to keep.
func CameraKeepOf(instance ref.Ref, config json.RawMessage) (CameraKeep, error) {
	spec := registry.Spec{Ref: instance, Config: config}

	settings, err := openSettings(spec)
	if err != nil {
		return CameraKeep{}, err
	}

	keep, written, err := historyDurationOf(spec, settings, historyKeepKey)
	if err != nil {
		return CameraKeep{}, err
	}

	if !written {
		keep = historyKeepDefault
	}

	storage, err := historyStorageOf(spec, settings)
	if err != nil {
		return CameraKeep{}, err
	}

	return CameraKeep{For: keep, Storage: storage}, nil
}

// historyStorageOf reads the storage instance the images are written into.
func historyStorageOf(spec registry.Spec, settings map[string]any) (string, error) {
	value, declared := settings[historyStorageKey]
	if !declared {
		return historyStorageDefault, nil
	}

	named, isString := value.(string)
	if !isString {
		return "", fmt.Errorf("%w: %s: config.%s is a %T and a storage name is a string",
			ErrAdapterConfig, spec.Ref, historyStorageKey, value)
	}

	return cmp.Or(named, historyStorageDefault), nil
}

// historyIntervalOf reads the cadence, and zero for a declaration that names
// none.
func historyIntervalOf(spec registry.Spec, settings map[string]any) (time.Duration, error) {
	every, _, err := historyDurationOf(spec, settings, historyEveryKey)

	return every, err
}

// historyDurationOf reads one duration of the history, and whether the
// declaration wrote it. A number is refused: the only spelling this accepts is
// a Go duration, the spelling every other one in the configuration takes.
func historyDurationOf(
	spec registry.Spec, settings map[string]any, key string,
) (held time.Duration, written bool, err error) {
	value, declared := settings[key]
	if !declared {
		return 0, false, nil
	}

	text, isString := value.(string)
	if !isString {
		return 0, false, fmt.Errorf("%w: %s: config.%s is a %T and takes a duration such as \"30s\"",
			ErrAdapterConfig, spec.Ref, key, value)
	}

	if text == "" {
		return 0, false, nil
	}

	held, err = time.ParseDuration(text)
	if err != nil {
		return 0, false, fmt.Errorf("%w: %s: config.%s: %w", ErrAdapterConfig, spec.Ref, key, err)
	}

	if held < 0 {
		return 0, false, fmt.Errorf("%w: %s: config.%s is %s and cannot be negative",
			ErrAdapterConfig, spec.Ref, key, text)
	}

	return held, true, nil
}
