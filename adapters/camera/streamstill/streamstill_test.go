package streamstill

import (
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/prusa3d/prusa-connect/sdk/cameraapi"
)

var frame = []byte{0xFF, 0xD8, 0xFF, 0xE0, 0x01, 0xFF, 0xD9}

// video stands in for the RTSP driver: it emits formats and streams body.
type video struct {
	formats []cameraapi.Format
	body    string
	opened  atomic.Int32
	format  cameraapi.Format
	closed  atomic.Bool
	err     error
	// refuse is a format the camera turns out not to send.
	refuse cameraapi.Format
}

func (v *video) Formats() []cameraapi.Format { return v.formats }

func (v *video) Open(_ context.Context, format cameraapi.Format) (cameraapi.Stream, error) {
	v.opened.Add(1)

	if format == v.refuse {
		return cameraapi.Stream{}, cameraapi.ErrFormatNotSupported
	}

	v.format = format

	if v.err != nil {
		return cameraapi.Stream{}, v.err
	}

	return cameraapi.Stream{
		Body:      &body{Reader: strings.NewReader(v.body), closed: &v.closed},
		MediaType: format.MediaType(),
	}, nil
}

type body struct {
	io.Reader

	closed *atomic.Bool
}

func (b *body) Close() error {
	b.closed.Store(true)

	return nil
}

func h264() *video {
	return &video{formats: []cameraapi.Format{cameraapi.FormatH264AnnexB}}
}

// fakeTool puts a program named ffmpeg on PATH that runs script with dir as
// $D, after recording its arguments in $D/args.
func fakeTool(t *testing.T, script string) string {
	t.Helper()

	dir := t.TempDir()
	program := "#!/bin/sh\nD='" + dir + "'\nprintf '%s\\n' \"$@\" > \"$D/args\"\n" + script + "\n"

	if err := os.WriteFile(filepath.Join(dir, Tool), []byte(program), 0o755); err != nil {
		t.Fatal(err)
	}

	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))

	return dir
}

func readLines(t *testing.T, path string) []string {
	t.Helper()

	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}

	return slices.DeleteFunc(strings.Split(string(raw), "\n"), func(s string) bool { return s == "" })
}

func TestNoToolIsNoStills(t *testing.T) {
	t.Setenv("PATH", t.TempDir())

	if _, err := New(h264()); !errors.Is(err, ErrNoTool) {
		t.Fatalf("New = %v; want ErrNoTool without ffmpeg", err)
	}
}

// ffmpeg reads the stream the driver opened on standard input and is never
// given an address.
func TestAFrameIsDecodedFromTheOpenedStream(t *testing.T) {
	dir := fakeTool(t, `cat > "$D/stdin"; printf '\377\330\377\340\001\377\331'`)
	stream := &video{
		formats: []cameraapi.Format{cameraapi.FormatH265AnnexB, cameraapi.FormatH264AnnexB},
		body:    "\x00\x00\x00\x01video",
	}

	stills, err := New(stream)
	if err != nil {
		t.Fatal(err)
	}

	shot, err := stills.Snapshot(t.Context())
	if err != nil {
		t.Fatal(err)
	}

	if !slices.Equal(shot.Bytes, frame) || shot.MediaType != "image/jpeg" || shot.Taken.IsZero() {
		t.Fatalf("snapshot = %+v", shot)
	}

	if stream.format != cameraapi.FormatH265AnnexB || !stream.closed.Load() {
		t.Fatalf("opened %q, closed %v; want the driver's first format, closed after",
			stream.format, stream.closed.Load())
	}

	if in, _ := os.ReadFile(filepath.Join(dir, "stdin")); string(in) != stream.body {
		t.Fatalf("ffmpeg read %q; want the stream", in)
	}

	args := readLines(t, filepath.Join(dir, "args"))
	if at := slices.Index(args, "-i"); at < 1 || args[at-1] != "hevc" || args[at+1] != "pipe:0" {
		t.Fatalf("args = %q; want -f hevc -i pipe:0", args)
	}
}

// A failed take is ErrTake, which is also ErrNoFrame, so the server shows no
// picture and logs nothing.
func TestAFailedTakeIsNoFrame(t *testing.T) {
	for name, tc := range map[string]struct {
		script string
		stream *video
	}{
		"exit":       {"exit 1", h264()},
		"no image":   {"printf 'not a picture'", h264()},
		"nothing":    {"", h264()},
		"too large":  {"head -c 9000000 /dev/zero", h264()},
		"no video":   {"", &video{formats: []cameraapi.Format{cameraapi.FormatMJPEG}}},
		"not opened": {"", &video{formats: []cameraapi.Format{cameraapi.FormatH264AnnexB}, err: errors.New("refused")}},
	} {
		t.Run(name, func(t *testing.T) {
			fakeTool(t, tc.script)

			stills, err := New(tc.stream)
			if err != nil {
				t.Fatal(err)
			}

			_, err = stills.Snapshot(t.Context())
			if !errors.Is(err, ErrTake) || !errors.Is(err, cameraapi.ErrNoFrame) {
				t.Fatalf("Snapshot = %v; want ErrTake and ErrNoFrame", err)
			}
		})
	}
}

func fakeStills(stream Stream, now *time.Time, run runner) *Stills {
	return &Stills{stream: stream, tool: Tool, run: run, now: func() time.Time { return *now }}
}

// A take, an image or a failure, answers every caller until it is stale.
func TestATakeAnswersUntilItIsStale(t *testing.T) {
	takes := 0
	fail := true
	now := time.Date(2026, 12, 13, 9, 0, 0, 0, time.UTC)
	stills := fakeStills(h264(), &now, func(context.Context, string, []string, io.Reader, int) ([]byte, error) {
		takes++
		if fail {
			return nil, errors.New("no key frame")
		}

		return frame, nil
	})

	for range 3 {
		if _, err := stills.Snapshot(t.Context()); !errors.Is(err, ErrTake) {
			t.Fatalf("Snapshot = %v; want the failure", err)
		}
	}

	if takes != 1 {
		t.Fatalf("takes = %d; want a failure to answer within Fresh", takes)
	}

	now, fail = now.Add(Fresh), false

	for range 3 {
		if _, err := stills.Snapshot(t.Context()); err != nil {
			t.Fatal(err)
		}
	}

	if takes != 2 {
		t.Fatalf("takes = %d; want one new take once the failure is stale", takes)
	}
}

// A take that fails does not take the picture away: the last image answers, with
// the time it was taken, until it is older than Stale.
func TestAFailedTakeAnswersTheLastImage(t *testing.T) {
	fail := false
	now := time.Date(2026, 12, 13, 9, 0, 0, 0, time.UTC)
	stills := fakeStills(h264(), &now, func(context.Context, string, []string, io.Reader, int) ([]byte, error) {
		if fail {
			return nil, errors.New("no key frame")
		}

		return frame, nil
	})

	first, err := stills.Snapshot(t.Context())
	if err != nil {
		t.Fatal(err)
	}

	now, fail = now.Add(Fresh), true

	// The first call takes and fails, and the second is answered within Fresh.
	for range 2 {
		shot, failed := stills.Snapshot(t.Context())
		if failed != nil || !slices.Equal(shot.Bytes, frame) || !shot.Taken.Equal(first.Taken) {
			t.Fatalf("Snapshot after a failed take = %v at %v, %v; want the last image", shot.Bytes, shot.Taken, failed)
		}
	}

	now = first.Taken.Add(Stale)

	if _, err = stills.Snapshot(t.Context()); !errors.Is(err, ErrTake) {
		t.Fatalf("Snapshot after Stale = %v; want the failure", err)
	}
}

// Callers during a take share it, and one whose request ends stops waiting.
func TestCallersShareOneTakeAndMayLeave(t *testing.T) {
	var takes atomic.Int32

	release := make(chan struct{})
	now := time.Date(2026, 12, 13, 9, 0, 0, 0, time.UTC)
	stills := fakeStills(h264(), &now, func(context.Context, string, []string, io.Reader, int) ([]byte, error) {
		takes.Add(1)
		<-release

		return frame, nil
	})

	leaving, leave := context.WithCancel(t.Context())
	left := make(chan error)

	go func() {
		_, err := stills.Snapshot(leaving)
		left <- err
	}()

	var waiting sync.WaitGroup

	for range 3 {
		waiting.Go(func() {
			if shot, err := stills.Snapshot(t.Context()); err != nil || !slices.Equal(shot.Bytes, frame) {
				t.Errorf("Snapshot = %v, %v", shot.Bytes, err)
			}
		})
	}

	leave()

	select {
	case err := <-left:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("a caller who left got %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("a caller who left kept waiting for the take")
	}

	close(release)
	waiting.Wait()

	if n := takes.Load(); n != 1 {
		t.Fatalf("takes = %d; want one shared take", n)
	}
}

// ffmpeg that stops reading its input still ends the take, while the stream
// keeps sending.
func TestATakeEndsWhenFFmpegStopsReading(t *testing.T) {
	fakeTool(t, `head -c 4 > /dev/null; printf '\377\330\377\340\001\377\331'`)

	reader, writer := io.Pipe()
	t.Cleanup(func() { _ = writer.Close() })

	go func() {
		chunk := make([]byte, 4096)
		for {
			if _, err := writer.Write(chunk); err != nil {
				return
			}
		}
	}()

	stream := &endless{video: h264(), reader: reader}

	stills, err := New(stream)
	if err != nil {
		t.Fatal(err)
	}

	done := make(chan error)

	go func() {
		_, taken := stills.Snapshot(t.Context())
		done <- taken
	}()

	select {
	case err = <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("the take did not end")
	}
}

// endless streams reader, and closing the body closes reader.
type endless struct {
	*video

	reader *io.PipeReader
}

func (e *endless) Open(context.Context, cameraapi.Format) (cameraapi.Stream, error) {
	return cameraapi.Stream{Body: e.reader, MediaType: "video/h264"}, nil
}

// A driver that has not described the camera yet lists H.264 first; an H.265
// camera refuses it, and the take opens H.265 instead.
func TestARefusedFormatIsFollowedByTheNext(t *testing.T) {
	dir := fakeTool(t, `printf '\377\330\377\340\001\377\331'`)
	stream := &video{
		formats: []cameraapi.Format{cameraapi.FormatH264AnnexB, cameraapi.FormatH265AnnexB},
		refuse:  cameraapi.FormatH264AnnexB,
	}

	stills, err := New(stream)
	if err != nil {
		t.Fatal(err)
	}

	if _, err = stills.Snapshot(t.Context()); err != nil {
		t.Fatal(err)
	}

	args := readLines(t, filepath.Join(dir, "args"))
	if stream.format != cameraapi.FormatH265AnnexB || !slices.Contains(args, "hevc") {
		t.Fatalf("opened %q with %q; want H.265", stream.format, args)
	}
}

// A caller with a deadline hears that there is no frame before its deadline,
// while the take goes on and answers the next caller.
func TestACallerHearsNoFrameBeforeItsDeadline(t *testing.T) {
	release := make(chan struct{})
	now := time.Date(2026, 12, 13, 9, 0, 0, 0, time.UTC)
	stills := fakeStills(h264(), &now, func(context.Context, string, []string, io.Reader, int) ([]byte, error) {
		<-release

		return frame, nil
	})

	ctx, cancel := context.WithTimeout(t.Context(), margin+200*time.Millisecond)
	defer cancel()

	_, err := stills.Snapshot(ctx)
	if !errors.Is(err, cameraapi.ErrNoFrame) || ctx.Err() != nil {
		t.Fatalf("Snapshot = %v with ctx %v; want ErrNoFrame before the deadline", err, ctx.Err())
	}

	close(release)

	if shot, taken := stills.Snapshot(t.Context()); taken != nil || !slices.Equal(shot.Bytes, frame) {
		t.Fatalf("the next caller got %v, %v; want the take", shot.Bytes, taken)
	}
}

// stalled never finishes opening until released, as a camera that withholds
// its PLAY answer within a long session timeout.
type stalled struct {
	*video

	release chan struct{}
	closed  atomic.Bool
}

func (s *stalled) Open(context.Context, cameraapi.Format) (cameraapi.Stream, error) {
	<-s.release

	return cameraapi.Stream{Body: &body{Reader: strings.NewReader(""), closed: &s.closed}}, nil
}

// A take gives up on a stream that does not open in time, and closes it when
// it opens late.
func TestAStalledOpenEndsWithTheTake(t *testing.T) {
	stream := &stalled{video: h264(), release: make(chan struct{})}
	stills := &Stills{stream: stream, tool: Tool, now: time.Now}

	ctx, cancel := context.WithTimeout(t.Context(), 100*time.Millisecond)
	defer cancel()

	if _, err := stills.openWithin(ctx, cameraapi.FormatH264AnnexB); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("openWithin = %v; want the deadline", err)
	}

	close(stream.release)

	for deadline := time.Now().Add(5 * time.Second); !stream.closed.Load(); {
		if time.Now().After(deadline) {
			t.Fatal("a stream that opened late was left open")
		}

		time.Sleep(10 * time.Millisecond)
	}
}

// A camera slower than Wait still has pictures: a caller who stops waiting gets
// the image the previous take produced, until it is older than Stale.
func TestACallerWhoStopsWaitingGetsTheLastImage(t *testing.T) {
	release := make(chan struct{}, 1)
	now := time.Date(2026, 12, 13, 9, 0, 0, 0, time.UTC)

	var clock sync.Mutex

	stills := &Stills{
		stream: h264(),
		tool:   Tool,
		now: func() time.Time {
			clock.Lock()
			defer clock.Unlock()

			return now
		},
		run: func(context.Context, string, []string, io.Reader, int) ([]byte, error) {
			<-release

			return frame, nil
		},
	}
	advance := func(by time.Duration) {
		clock.Lock()
		now = now.Add(by)
		clock.Unlock()
	}
	impatient := func() (cameraapi.Snapshot, error) {
		ctx, cancel := context.WithTimeout(t.Context(), margin+100*time.Millisecond)
		defer cancel()

		return stills.Snapshot(ctx)
	}

	if _, err := impatient(); !errors.Is(err, cameraapi.ErrNoFrame) {
		t.Fatalf("first capture = %v; want no frame yet", err)
	}

	release <- struct{}{}

	for !stills.hasGood() {
		time.Sleep(10 * time.Millisecond)
	}

	advance(30 * time.Second)

	shot, err := impatient()
	if err != nil || !slices.Equal(shot.Bytes, frame) {
		t.Fatalf("second capture = %v, %v; want the last image", shot.Bytes, err)
	}

	advance(Stale)

	if _, err = impatient(); !errors.Is(err, cameraapi.ErrNoFrame) {
		t.Fatalf("capture after Stale = %v; want no frame", err)
	}

	release <- struct{}{}
}

func (s *Stills) hasGood() bool {
	s.mu.Lock()
	defer s.mu.Unlock()

	return !s.good.Taken.IsZero()
}
