// Command spaghetti-detection looks at the camera pictures the server stores
// while a printer prints, and raises an alert when they look like a failed
// print.
//
// It looks with a trained model an administrator downloads onto this server.
// No picture leaves the server. A person may let it pause a printer, one
// printer at a time, by granting it operate on that printer.
//
// # The routes
//
//	GET    /detector                                   the model: downloaded or not, and its license
//	POST   /detector/download                          download it (administrator)
//	DELETE /detector                                   delete it, or stop its download (administrator)
//	GET    /alerts                                     the alerts that stand, for the caller's printers
//	GET    /printers/{printer}                         the choices, the readings and the alerts of a printer
//	PUT    /printers/{printer}                         change the choices (operate)
//	POST   /printers/{printer}/alerts/{alert}/dismiss  the print is fine (operate)
//	GET    /printers/{printer}/alerts/{alert}/pictures/{number}  a picture behind an alert
//	GET    /printers/{printer}/readings/{reading}/picture        a picture of the running print
//
// Each path is relative to the address the server gives this module, so a
// caller reaches the first one at /api/v1/modules/<namespace>/detector.
package main

import (
	"context"
	_ "embed"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"sync"
	"time"

	"github.com/prusa3d/prusa-connect/sdk/accessapi"
	"github.com/prusa3d/prusa-connect/sdk/busapi"
	"github.com/prusa3d/prusa-connect/sdk/deviceapi"
	"github.com/prusa3d/prusa-connect/sdk/extension"
	"github.com/prusa3d/prusa-connect/sdk/routesapi"
	"github.com/prusa3d/prusa-connect/sdk/storageapi"
	"github.com/prusa3d/prusa-connect/sdk/wire"
	"github.com/prusa3d/prusa-connect/sdk/wirerpc"

	"github.com/esaueng/spaghetti-detection/internal/detector"
	"github.com/esaueng/spaghetti-detection/internal/routes"
	"github.com/esaueng/spaghetti-detection/internal/store"
	"github.com/esaueng/spaghetti-detection/internal/watch"
)

// What this module reports when the host asks it what it is. The version is
// the newest entry of CHANGELOG.md and the version module.yaml declares, and
// changelog_test.go holds the three together.
const (
	name    = "spaghetti-detection"
	release = extension.Version("0.1.0")
)

// openAPI is the fragment describing the routes, with every path relative to
// the mount.
//
//go:embed openapi.json
var openAPI []byte

func main() {
	if err := run(); err != nil {
		fmt.Fprintf(os.Stderr, "%s: %v\n", name, err)
		os.Exit(1)
	}
}

// run writes the handshake line and then serves frames until the host closes
// the channel.
func run() error {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()

	line, err := wire.Handshake{
		Protocol: wire.ProtocolMajor,
		MinMinor: wire.MinMinor,
		MaxMinor: wire.MaxMinor,
		Address:  wire.StdioAddress,
	}.Line()
	if err != nil {
		return fmt.Errorf("render the handshake: %w", err)
	}

	if _, err = os.Stdout.WriteString(line); err != nil {
		return fmt.Errorf("write the handshake: %w", err)
	}

	serves := wirerpc.Methods{}

	conn, err := wirerpc.NewConn(stdio{}, wirerpc.Options{Role: wirerpc.RoleChild, Methods: serves})
	if err != nil {
		return fmt.Errorf("build the session: %w", err)
	}

	held := &module{
		devices: deviceapi.NewClient(conn),
		files:   storageapi.NewClient(conn),
		access:  accessapi.NewClient(conn),
		bus:     busapi.NewClient(conn),
		subscribe: func(ctx context.Context, p busapi.SubscribeParams, onWindow func(busapi.Window) error) error {
			return busapi.Subscribe(ctx, conn, p, onWindow) //nolint:wrapcheck // the watcher logs it
		},
		release: detector.PrintGuard(),
		log:     slog.New(slog.NewTextHandler(os.Stderr, nil)).With("module", name),
	}
	defer held.stop()

	maps.Copy(serves, held.methods())

	// The pid is here because the host's log is the only place a person sees
	// this process. Nothing on the wire carries it.
	fmt.Fprintf(os.Stderr, "%s %s is serving on stdio as pid %d\n", name, release, os.Getpid())

	if err = conn.Serve(ctx); err != nil {
		return fmt.Errorf("serve: %w", err)
	}

	return nil
}

// settings is what the operator writes under this instance's config block.
type settings struct {
	Threads int `json:"threads"`
}

// maxThreads bounds the setting.
const maxThreads = 64

var errSettings = errors.New("spaghetti-detection: the settings were not accepted")

// workers is how many goroutines a look keeps busy. By default it is half the
// processor and at most four, because the server and the slicer run beside it.
func (s settings) workers(processors int) (int, error) {
	const byDefault, halves = 4, 2

	switch {
	case s.Threads < 0 || s.Threads > maxThreads:
		return 0, fmt.Errorf("%w: threads is %d and takes 0 to %d", errSettings, s.Threads, maxThreads)
	case s.Threads > 0:
		return s.Threads, nil
	}

	return min(max(processors/halves, 1), byDefault), nil
}

// module is everything this process holds once the host sent its settings.
type module struct {
	devices   watch.Devices
	files     watch.Files
	access    routes.Access
	bus       watch.Bus
	subscribe watch.Subscribe
	release   detector.Release
	log       *slog.Logger

	mu     sync.Mutex
	state  routes.State
	cancel context.CancelFunc
	done   chan struct{}
}

// methods is the lifecycle set every module answers, plus the routes.
func (m *module) methods() wirerpc.Methods {
	return wirerpc.Methods{
		wirerpc.MethodInfo: func(context.Context, wirerpc.Call) (any, error) {
			return routesapi.Describe(wirerpc.Info{
				Name:     name,
				Version:  release,
				Contract: wirerpc.Contract,
				Serves:   []wirerpc.Method{wirerpc.MethodConfigure},
			}, openAPI)
		},
		wirerpc.MethodShutdown: func(context.Context, wirerpc.Call) (any, error) {
			fmt.Fprintf(os.Stderr, "%s was asked to stop\n", name)
			m.stop()

			return nil, nil
		},
		wirerpc.MethodConfigure: wirerpc.ConfigureGranted(m.configure),
		routesapi.MethodServe: routesapi.Serve(
			routes.New(routes.Service{State: m.current, Access: m.access, Log: m.log}),
		),
	}
}

// idle is how long the model stays in memory after the last picture. Cameras
// that keep a picture every few minutes find it there.
const idle = 10 * time.Minute

// configure applies the settings and starts to follow the pictures.
func (m *module) configure(ctx context.Context, sent settings, grants wirerpc.Grants) error {
	workers, err := sent.workers(runtime.NumCPU())
	if err != nil {
		return err
	}

	m.mu.Lock()
	defer m.mu.Unlock()

	if m.state.Ready {
		return fmt.Errorf("%w: they were sent twice", errSettings)
	}

	if grants.Data == "" {
		m.state = routes.State{Ready: true, Problem: "the operator granted no data directory, so this module " +
			"cannot keep the detector or an alert. Install it again with approve."}

		return nil
	}

	kept, err := store.Open(grants.Data)
	if err != nil {
		return fmt.Errorf("spaghetti-detection: %w", err)
	}

	eyes, err := detector.Open(detector.Config{
		Dir: filepath.Join(grants.Data, "detector"), Release: m.release, Client: detector.NewHTTPClient(),
		Workers: workers, Idle: idle, Log: m.log,
	})
	if err != nil {
		return fmt.Errorf("spaghetti-detection: %w", err)
	}

	watcher := watch.New(watch.Deps{
		Devices: m.devices, Files: m.files, Access: m.access, Bus: m.bus, Subscribe: m.subscribe,
		Detector: eyes, Ready: func() bool { return eyes.Status().Phase == detector.Ready },
		Store: kept, Log: m.log, Now: time.Now,
	})

	// The watcher and a download outlive this call and end when the host stops
	// the module, so they run under a context of their own.
	background, cancel := context.WithCancel(context.WithoutCancel(ctx))
	done := make(chan struct{})

	go func() {
		defer close(done)

		watcher.Run(background)
	}()

	m.cancel, m.done = cancel, done
	m.state = routes.State{Ready: true, Detector: eyes, Store: kept, Watcher: watcher, Background: background}

	return nil
}

// current is the state the routes read.
func (m *module) current() routes.State {
	m.mu.Lock()
	defer m.mu.Unlock()

	return m.state
}

// stop ends the watcher and waits for it, so that no file is left half
// written. It runs once, whichever of shutdown and the end of run comes first.
func (m *module) stop() {
	m.mu.Lock()
	cancel, done := m.cancel, m.done
	m.cancel = nil
	m.mu.Unlock()

	if cancel == nil {
		return
	}

	cancel()

	select {
	case <-done:
	case <-time.After(stopFor):
	}
}

// stopFor bounds the wait for the picture that is being looked at.
const stopFor = 5 * time.Second

// stdio is the pair the host handed over. Close shuts the reading half, which
// is what ends a session whose host has gone quiet.
type stdio struct{}

func (stdio) Read(p []byte) (int, error)  { return os.Stdin.Read(p) }
func (stdio) Write(p []byte) (int, error) { return os.Stdout.Write(p) }
func (stdio) Close() error                { return os.Stdin.Close() }
