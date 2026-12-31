// Package detector keeps the trained models on this server: it downloads
// them, checks that they are the ones named, and looks at pictures with them.
package detector

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"image"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/esaueng/spaghetti-detection/internal/onnx"
	"github.com/esaueng/spaghetti-detection/internal/vision"
)

// The refusals of this package.
var (
	// ErrMissing reports a look at a picture before the models are downloaded.
	ErrMissing = errors.New("the detector is not downloaded")
	// ErrRunning reports a download asked for while one runs.
	ErrRunning = errors.New("the detector is already being downloaded")
	// ErrDownload reports a download that did not complete.
	ErrDownload = errors.New("the download did not complete")
	// ErrDigest reports a file that is not the one the release names.
	ErrDigest = errors.New("the file is not the one the release names")
)

// Phase is where the detector stands.
type Phase string

// The phases of a detector.
const (
	Missing     Phase = "missing"
	Downloading Phase = "downloading"
	Ready       Phase = "ready"
)

// Reason is why the last download failed, for a person to read about in
// their own language.
type Reason string

// The reasons a download fails.
const (
	// NoAnswer is a server that could not be reached or stopped answering.
	NoAnswer Reason = "download"
	// WrongFile is a file that is not the one the release names.
	WrongFile Reason = "digest"
	// NoRoom is a file this server could not write.
	NoRoom Reason = "disk"
)

// Status is the detector as the interface shows it. Failed is empty when the
// last download went well or none ran.
type Status struct {
	Phase  Phase
	Done   int64
	Total  int64
	Failed Reason
}

// folderMode and fileMode keep the files to the user the server runs as.
const (
	folderMode = 0o750
	fileMode   = 0o600
)

// Config is what a detector is opened with.
type Config struct {
	// Dir is the folder the models are kept in.
	Dir     string
	Release Release
	Client  *http.Client
	// Workers is how many goroutines one look may keep busy.
	Workers int
	// Idle is how long the models stay in memory after the last look.
	Idle time.Duration
	Log  *slog.Logger
}

// Detector is the models of one release on this server.
type Detector struct {
	config Config

	mu     sync.Mutex
	status Status
	cancel context.CancelFunc

	// looking is held for the length of a look, so that the pictures of
	// several printers take turns on the processor.
	looking sync.Mutex
	scorer  *vision.Scorer
	unload  *time.Timer
}

// Open reads which models the folder holds. A file that is not the one named
// counts as missing.
func Open(config Config) (*Detector, error) {
	if err := os.MkdirAll(config.Dir, folderMode); err != nil {
		return nil, fmt.Errorf("make the folder of the detector: %w", err)
	}

	d := &Detector{config: config, status: Status{Phase: Ready, Total: config.Release.Size()}}

	for _, f := range config.Release.files() {
		if _, err := d.read(f); err != nil {
			d.status.Phase = Missing

			break
		}
	}

	return d, nil
}

// Release is what this detector is.
func (d *Detector) Release() Release { return d.config.Release }

// Status is where the detector stands now.
func (d *Detector) Status() Status {
	d.mu.Lock()
	defer d.mu.Unlock()

	return d.status
}

// Download starts to fetch the models and answers at once. Status follows it.
// It ends early with ctx or Remove. A detector that is there already stays.
func (d *Detector) Download(ctx context.Context) error {
	d.mu.Lock()
	defer d.mu.Unlock()

	switch d.status.Phase {
	case Ready:
		return nil
	case Downloading:
		return ErrRunning
	case Missing:
	}

	ctx, cancel := context.WithCancel(ctx)
	d.cancel = cancel
	d.status = Status{Phase: Downloading, Total: d.config.Release.Size()}

	go func() {
		defer cancel()

		err := d.fetchAll(ctx)

		d.mu.Lock()
		defer d.mu.Unlock()

		d.cancel = nil
		d.status = Status{Phase: Ready, Total: d.config.Release.Size()}

		if err != nil {
			d.status.Phase = Missing

			if ctx.Err() == nil {
				d.status.Failed = reasonOf(err)
				d.config.Log.WarnContext(ctx, "the detector could not be downloaded", "error", err)
			}
		}
	}()

	return nil
}

// Remove stops a download and deletes the models.
func (d *Detector) Remove() error {
	d.looking.Lock()
	defer d.looking.Unlock()

	d.mu.Lock()
	defer d.mu.Unlock()

	if d.status.Phase == Downloading {
		// The download notes its own end. A second Remove deletes what it left.
		d.cancel()

		return nil
	}

	d.drop()
	d.status = Status{Phase: Missing, Total: d.config.Release.Size()}

	for _, f := range d.config.Release.files() {
		if err := os.Remove(d.path(f)); err != nil && !errors.Is(err, os.ErrNotExist) {
			return fmt.Errorf("delete the detector: %w", err)
		}
	}

	return nil
}

// Score is how likely a picture shows a failed print, from 0 to 1.
func (d *Detector) Score(ctx context.Context, img image.Image) (float64, error) {
	return d.look(func(s *vision.Scorer) (float64, error) { return s.Score(ctx, img) })
}

// Confirm is the second opinion on a picture that scored high.
func (d *Detector) Confirm(ctx context.Context, img image.Image) (float64, error) {
	return d.look(func(s *vision.Scorer) (float64, error) { return s.Confirm(ctx, img) })
}

// look runs work with the models in memory. They are read from the disk for
// the first look and dropped once nobody looked for a while, because a
// printer that rests needs none of the memory.
func (d *Detector) look(work func(s *vision.Scorer) (float64, error)) (float64, error) {
	d.looking.Lock()
	defer d.looking.Unlock()

	if d.Status().Phase != Ready {
		return 0, ErrMissing
	}

	if d.scorer == nil {
		scorer, err := d.load()
		if err != nil {
			return 0, err
		}

		d.scorer = scorer
	}

	if d.unload != nil {
		d.unload.Stop()
	}

	d.unload = time.AfterFunc(d.config.Idle, func() {
		d.looking.Lock()
		defer d.looking.Unlock()

		d.scorer = nil
	})

	return work(d.scorer)
}

// drop forgets the models in memory. The caller holds looking.
func (d *Detector) drop() {
	d.scorer = nil

	if d.unload != nil {
		d.unload.Stop()
	}
}

func (d *Detector) load() (*vision.Scorer, error) {
	release := d.config.Release
	s := &vision.Scorer{PassFrom: release.PassFrom}

	for _, part := range []struct {
		file File
		into *vision.Runner
	}{{release.Main, &s.Main}, {release.Screen, &s.Screen}, {release.Verify, &s.Verify}} {
		data, err := d.read(part.file)
		if err != nil {
			return nil, err
		}

		if *part.into, err = onnx.Load(data, d.config.Workers); err != nil {
			return nil, fmt.Errorf("load the detector: %w", err)
		}
	}

	return s, nil
}

// path is where one file is kept. It is named by its digest, so that a later
// release never meets the file of an earlier one.
func (d *Detector) path(f File) string { return filepath.Join(d.config.Dir, f.SHA256+".onnx") }

// read answers the bytes of one file, unless they are not the ones named.
func (d *Detector) read(f File) ([]byte, error) {
	info, err := os.Stat(d.path(f))
	if err != nil {
		return nil, fmt.Errorf("read the detector: %w", err)
	}

	if info.Size() != f.Size {
		return nil, fmt.Errorf("read the detector: %w", ErrDigest)
	}

	data, err := os.ReadFile(d.path(f))
	if err != nil {
		return nil, fmt.Errorf("read the detector: %w", err)
	}

	if sum := sha256.Sum256(data); hex.EncodeToString(sum[:]) != f.SHA256 {
		return nil, fmt.Errorf("read the detector: %w", ErrDigest)
	}

	return data, nil
}

func (d *Detector) fetchAll(ctx context.Context) error {
	done := int64(0)

	for _, f := range d.config.Release.files() {
		if _, err := d.read(f); err != nil {
			if err = d.fetch(ctx, f, done); err != nil {
				return err
			}
		}

		done += f.Size
		d.progress(done)
	}

	return nil
}

func (d *Detector) progress(done int64) {
	d.mu.Lock()
	defer d.mu.Unlock()

	d.status.Done = done
}

// errWrite marks a failure to write the file here, rather than to get it.
var errWrite = errors.New("write the file")

// fetch downloads one file beside its place and moves it there once it is
// whole and the one named.
func (d *Detector) fetch(ctx context.Context, f File, before int64) (err error) {
	part, err := os.OpenFile(d.path(f)+".part", os.O_CREATE|os.O_TRUNC|os.O_WRONLY, fileMode)
	if err != nil {
		return fmt.Errorf("%w: %w", errWrite, err)
	}

	defer func() {
		if err != nil {
			_ = os.Remove(part.Name()) // the download failed, and this is its rest
		}
	}()

	sum := sha256.New()
	err = d.copyTo(ctx, f, io.MultiWriter(sum, written{part}, counter(func(n int64) { d.progress(before + n) })))

	if closed := part.Close(); err == nil && closed != nil {
		err = fmt.Errorf("%w: %w", errWrite, closed)
	}

	if err != nil {
		return err
	}

	if hex.EncodeToString(sum.Sum(nil)) != f.SHA256 {
		return fmt.Errorf("%s: %w", f.URL, ErrDigest)
	}

	if err = os.Rename(part.Name(), d.path(f)); err != nil {
		return fmt.Errorf("%w: %w", errWrite, err)
	}

	return nil
}

func (d *Detector) copyTo(ctx context.Context, f File, into io.Writer) error {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, f.URL, nil)
	if err != nil {
		return fmt.Errorf("%w: %w", ErrDownload, err)
	}

	response, err := d.config.Client.Do(request)
	if err != nil {
		return fmt.Errorf("%w: %w", ErrDownload, err)
	}

	defer func() { _ = response.Body.Close() }() // a read error below is the one worth reporting

	if response.StatusCode != http.StatusOK {
		return fmt.Errorf("%w: %s answered %s", ErrDownload, f.URL, response.Status)
	}

	// One byte past the size tells a longer file from the one named.
	copied, err := io.Copy(into, io.LimitReader(response.Body, f.Size+1))

	switch {
	case errors.Is(err, errWrite):
		return err
	case err != nil:
		return fmt.Errorf("%w: %w", ErrDownload, err)
	case copied != f.Size:
		return fmt.Errorf("%s: %w: %d bytes instead of %d", f.URL, ErrDigest, copied, f.Size)
	}

	return nil
}

// written marks an error of the file as one of this server's own.
type written struct{ file *os.File }

func (w written) Write(p []byte) (int, error) {
	n, err := w.file.Write(p)
	if err != nil {
		return n, fmt.Errorf("%w: %w", errWrite, err)
	}

	return n, nil
}

// counter reports how many bytes went through it.
func counter(report func(n int64)) io.Writer { return &counting{report: report} }

type counting struct {
	report func(n int64)
	n      int64
}

func (c *counting) Write(p []byte) (int, error) {
	c.n += int64(len(p))
	c.report(c.n)

	return len(p), nil
}

func reasonOf(err error) Reason {
	switch {
	case errors.Is(err, errWrite):
		return NoRoom
	case errors.Is(err, ErrDigest):
		return WrongFile
	}

	return NoAnswer
}

// The bounds of a download.
const (
	maxRedirects = 5
	patience     = 30 * time.Minute
)

// NewHTTPClient is the client a download uses. It follows a redirect only to
// another https address.
func NewHTTPClient() *http.Client {
	return &http.Client{
		Timeout: patience,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if req.URL.Scheme != "https" || len(via) >= maxRedirects {
				return fmt.Errorf("%w: a redirect to %s", ErrDownload, req.URL.Scheme)
			}

			return nil
		},
	}
}
