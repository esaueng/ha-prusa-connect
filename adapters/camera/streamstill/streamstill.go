// Package streamstill takes a still image from a camera's video stream. The
// RTSP driver only relays the stream and decodes nothing, so this package
// opens the stream through that driver and pipes it into ffmpeg, which decodes
// one frame and writes it as JPEG. A camera with no still image of its own then
// has one for the thumbnail and the camera wall.
//
// ffmpeg never sees the camera's address: the driver dials it with its own
// credentials and redirect rules, and ffmpeg reads the video on standard input.
// No password or token appears in the process list.
package streamstill

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os/exec"
	"sync"
	"time"

	"github.com/prusa3d/prusa-connect/sdk/cameraapi"
)

const (
	// Tool is the program that decodes the frame. It is looked up on PATH.
	Tool = "ffmpeg"
	// Fresh is how long a take, an image or a failure, answers every caller
	// before the next call takes again. A wall of cameras that refreshes
	// every few seconds then opens each stream at most this often.
	Fresh = 5 * time.Second
	// Timeout bounds one take: connecting, waiting for a key frame and
	// decoding it. A camera sends a key frame every few seconds.
	Timeout = 20 * time.Second
	// Wait is the longest a caller waits for a take. It is under the 10
	// seconds the host gives one call into a camera, so a caller hears that
	// there is no frame yet instead of timing out. The take goes on and
	// answers the next caller.
	Wait = 8 * time.Second
	// Stale is how old the last image may be and still answer after a failed
	// take, or a caller who stops waiting for a slow one. A camera that needs
	// longer than Wait to give a frame, or that misses one take, then still
	// has pictures, with the time each was taken.
	Stale = time.Minute
	// margin is how long before its own deadline a caller stops waiting.
	margin = time.Second
	// MaxBytes is the largest image kept. A JPEG of a 4K frame is well under
	// it.
	MaxBytes = 8 << 20
)

var (
	// ErrNoTool reports a machine without ffmpeg on PATH, which takes no
	// stills.
	ErrNoTool = errors.New("streamstill: ffmpeg is not installed")
	// ErrTake reports a take that produced no image. It also matches
	// cameraapi.ErrNoFrame, so a camera that cannot be read now shows no
	// picture instead of an error.
	ErrTake = errors.New("streamstill: the stream gave no image")
)

// Stream is what Stills needs of the camera's stream driver.
type Stream interface {
	Formats() []cameraapi.Format
	Open(ctx context.Context, format cameraapi.Format) (cameraapi.Stream, error)
}

// runner runs the tool with args, feeding it in, and returns what it wrote to
// standard output, at most limit bytes. Tests replace it.
type runner func(ctx context.Context, tool string, args []string, in io.Reader, limit int) ([]byte, error)

// flight is one take. Its result is set before done is closed.
type flight struct {
	done  chan struct{}
	shot  cameraapi.Snapshot
	err   error
	ended time.Time
}

// Stills takes still images from one stream.
type Stills struct {
	stream Stream
	tool   string
	run    runner
	now    func() time.Time

	// mu guards last and current. Callers who arrive during a take wait for
	// its result instead of opening the stream again.
	mu      sync.Mutex
	last    *flight
	current *flight
	// good is the newest image a take produced, kept across failed takes.
	good cameraapi.Snapshot
}

// New returns the Stills of stream. It returns ErrNoTool when ffmpeg is not
// installed here, because then there is nothing to take images with.
func New(stream Stream) (*Stills, error) {
	tool, err := exec.LookPath(Tool)
	if err != nil {
		return nil, fmt.Errorf("%w: %w", ErrNoTool, err)
	}

	return &Stills{stream: stream, tool: tool, run: runTool, now: time.Now}, nil
}

// Snapshot is the newest image, taken now when the last take is older than
// Fresh. A failed take is kept as long: it answers the last image while that is
// younger than Stale, and otherwise ErrTake, which is a cameraapi.ErrNoFrame. A
// caller stops waiting after Wait, shortly before its ctx would end, or when it
// ends, and gets the last image or hears that there is no frame yet; the take
// goes on for the next caller, within Timeout.
func (s *Stills) Snapshot(ctx context.Context) (cameraapi.Snapshot, error) {
	s.mu.Lock()

	if s.last != nil && s.now().Sub(s.last.ended) < Fresh {
		last := s.last
		s.mu.Unlock()

		return s.answer(last)
	}

	if s.current == nil {
		s.current = &flight{done: make(chan struct{})}
		go s.take(context.WithoutCancel(ctx), s.current)
	}

	current := s.current
	s.mu.Unlock()

	patience := Wait
	if deadline, ok := ctx.Deadline(); ok {
		patience = min(patience, time.Until(deadline)-margin)
	}

	timer := time.NewTimer(max(patience, 0))
	defer timer.Stop()

	select {
	case <-current.done:
		return s.answer(current)
	case <-timer.C:
		return s.meanwhile(fmt.Errorf("%w: the frame is still being taken", cameraapi.ErrNoFrame))
	case <-ctx.Done():
		return s.meanwhile(fmt.Errorf("%w: %w", cameraapi.ErrNoFrame, ctx.Err()))
	}
}

// answer is what a finished take answers.
func (s *Stills) answer(done *flight) (cameraapi.Snapshot, error) {
	if done.err != nil {
		return s.meanwhile(done.err)
	}

	return done.shot, nil
}

// meanwhile answers a caller no new image reached: the last image when it is
// younger than Stale, and otherwise why.
func (s *Stills) meanwhile(why error) (cameraapi.Snapshot, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if !s.good.Taken.IsZero() && s.now().Sub(s.good.Taken) < Stale {
		return s.good, nil
	}

	return cameraapi.Snapshot{}, why
}

// take runs one take and publishes its result.
func (s *Stills) take(ctx context.Context, into *flight) {
	ctx, cancel := context.WithTimeout(ctx, Timeout)
	defer cancel()

	shot, err := s.decode(ctx)
	if err != nil {
		err = fmt.Errorf("%w: %w: %w", cameraapi.ErrNoFrame, ErrTake, err)
	}

	s.mu.Lock()
	into.shot, into.err, into.ended = shot, err, s.now()
	s.last, s.current = into, nil

	if err == nil {
		s.good = shot
	}
	s.mu.Unlock()

	close(into.done)
}

// decode opens the stream in the first format ffmpeg reads here and returns
// one frame of it as JPEG.
func (s *Stills) decode(ctx context.Context) (cameraapi.Snapshot, error) {
	stream, demuxer, err := s.open(ctx)
	if err != nil {
		return cameraapi.Snapshot{}, err
	}

	// Closing the body also ends a read that the copy into ffmpeg is still
	// blocked in.
	defer func() { _ = stream.Body.Close() }()

	frame, err := s.run(ctx, s.tool, args(demuxer), stream.Body, MaxBytes)
	if err != nil {
		return cameraapi.Snapshot{}, err
	}

	if !isJPEG(frame) {
		return cameraapi.Snapshot{}, errors.New("the output is not a JPEG image")
	}

	return cameraapi.Snapshot{Bytes: frame, MediaType: cameraapi.FormatJPEG.MediaType(), Taken: s.now()}, nil
}

// demuxers are the ffmpeg demuxers of the elementary streams it reads here.
var demuxers = map[cameraapi.Format]string{ //nolint:exhaustive // Only Annex B elementary streams are piped.
	cameraapi.FormatH264AnnexB: "h264",
	cameraapi.FormatH265AnnexB: "hevc",
}

// open opens the stream in each format ffmpeg reads, in the driver's order,
// until one opens. A driver that has not yet described the camera lists H.264
// first and refuses it for an H.265 camera, so the next format is tried.
func (s *Stills) open(ctx context.Context) (cameraapi.Stream, string, error) {
	err := errors.New("the stream is neither H.264 nor H.265")

	for _, format := range s.stream.Formats() {
		demuxer, ok := demuxers[format]
		if !ok {
			continue
		}

		var stream cameraapi.Stream

		stream, err = s.openWithin(ctx, format)
		if err == nil {
			return stream, demuxer, nil
		}

		if !errors.Is(err, cameraapi.ErrFormatNotSupported) {
			break
		}
	}

	return cameraapi.Stream{}, "", fmt.Errorf("opening the stream: %w", err)
}

// opened is the result of one Open.
type opened struct {
	stream cameraapi.Stream
	err    error
}

// openWithin opens the stream and gives up when ctx ends. The RTSP driver
// bounds its handshake by the session timeout the camera announces, which may
// be longer than a take. A stream that opens after the take gave up is
// closed.
func (s *Stills) openWithin(ctx context.Context, format cameraapi.Format) (cameraapi.Stream, error) {
	result := make(chan opened, 1)

	go func() {
		stream, err := s.stream.Open(ctx, format)
		result <- opened{stream, err}
	}()

	select {
	case got := <-result:
		return got.stream, got.err
	case <-ctx.Done():
		go func() {
			if late := <-result; late.err == nil {
				_ = late.stream.Body.Close()
			}
		}()

		return cameraapi.Stream{}, fmt.Errorf("streamstill: %w", ctx.Err())
	}
}

// args reads the elementary stream on standard input and writes its first
// decoded frame to standard output as one JPEG.
func args(demuxer string) []string {
	return []string{
		"-nostdin", "-hide_banner", "-loglevel", "error",
		"-f", demuxer, "-i", "pipe:0",
		"-an", "-frames:v", "1",
		"-f", "image2", "-c:v", "mjpeg", "-q:v", "4",
		"pipe:1",
	}
}

// isJPEG checks the start and end markers.
func isJPEG(frame []byte) bool {
	return len(frame) > 4 &&
		bytes.HasPrefix(frame, []byte{0xff, 0xd8}) &&
		bytes.HasSuffix(bytes.TrimRight(frame, "\x00"), []byte{0xff, 0xd9})
}

// limited keeps at most limit bytes and cancels the run when more arrive.
type limited struct {
	buf    bytes.Buffer
	limit  int
	over   bool
	cancel context.CancelFunc
}

func (w *limited) Write(p []byte) (int, error) {
	if w.buf.Len()+len(p) > w.limit {
		w.over = true
		w.cancel()

		return len(p), nil
	}

	return w.buf.Write(p)
}

// runTool runs the tool with in on its standard input and keeps at most limit
// bytes of its output. Its error output goes to the null device. The copy into
// the tool runs on its own: the caller closes in to end it, so Wait never waits
// on a read from the camera.
func runTool(ctx context.Context, tool string, args []string, in io.Reader, limit int) ([]byte, error) {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()

	out := &limited{limit: limit, cancel: cancel}
	cmd := exec.CommandContext(ctx, tool, args...)
	cmd.Stdout = out
	cmd.WaitDelay = time.Second

	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, fmt.Errorf("streamstill: %w", err)
	}

	if err = cmd.Start(); err != nil {
		return nil, fmt.Errorf("streamstill: %w", err)
	}

	go func() {
		_, _ = io.Copy(stdin, in)
		_ = stdin.Close()
	}()

	waitErr := cmd.Wait()

	switch {
	case out.over:
		return nil, fmt.Errorf("streamstill: the image is larger than %d bytes", limit)
	case ctx.Err() != nil:
		return nil, fmt.Errorf("streamstill: %w", ctx.Err())
	case waitErr != nil:
		return nil, fmt.Errorf("streamstill: %s exited: %w", Tool, waitErr)
	}

	return out.buf.Bytes(), nil
}
