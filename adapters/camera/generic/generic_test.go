package generic_test

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/prusa3d/prusa-connect/adapters/camera/generic"
	"github.com/prusa3d/prusa-connect/sdk/cameraapi"
)

var jpeg = []byte{0xFF, 0xD8, 0xFF, 0xE0, 0x01, 0xFF, 0xD9}

func build(t *testing.T, config map[string]any) cameraapi.Camera {
	t.Helper()

	camera, err := generic.New(cameraapi.ProviderSpec{ID: "front", Type: generic.Type, Config: config})
	if err != nil {
		t.Fatal(err)
	}

	t.Cleanup(func() { _ = camera.Close() })

	return camera
}

// With no address at all it is a camera that sends its own images, and it
// declares a still image and no stream.
func TestACameraWithNoAddressTakesTheImagesItSends(t *testing.T) {
	t.Parallel()

	camera := build(t, nil)

	if got := camera.Formats(); !slices.Equal(got, []cameraapi.Format{cameraapi.FormatJPEG}) {
		t.Fatalf("formats %v", got)
	}

	if _, err := camera.Snapshot(t.Context()); !errors.Is(err, cameraapi.ErrNoFrame) {
		t.Fatalf("before any image: %v", err)
	}

	receiver, ok := camera.(cameraapi.Receiver)
	if !ok {
		t.Fatal("the camera takes no image")
	}

	if err := receiver.Accept(t.Context(), cameraapi.Snapshot{
		Bytes: jpeg, MediaType: "image/jpeg", Taken: time.Now(),
	}); err != nil {
		t.Fatal(err)
	}

	shot, err := camera.Snapshot(t.Context())
	if err != nil || !bytes.Equal(shot.Bytes, jpeg) {
		t.Fatalf("snapshot %v %v", shot.Bytes, err)
	}

	if _, err = camera.Open(t.Context(), cameraapi.FormatMJPEG); !errors.Is(err, cameraapi.ErrFormatNotSupported) {
		t.Fatalf("a stream from a camera that declares none: %v", err)
	}

	// The device decides how often it sends, so the camera declares no pace.
	if paced, isPaced := camera.(cameraapi.Paced); !isPaced || paced.MinInterval() != 0 {
		t.Fatal("a camera that is sent its images declared a pace")
	}
}

// With a snapshot address the images are fetched, and an image sent to it is
// refused rather than replaced by the next fetch.
func TestASnapshotAddressIsFetchedAndTakesNoSentImage(t *testing.T) {
	t.Parallel()

	device := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "image/jpeg")
		_, _ = w.Write(jpeg)
	}))
	t.Cleanup(device.Close)

	camera := build(t, map[string]any{"snapshot_url": device.URL + "/snap.jpg"})

	shot, err := camera.Snapshot(t.Context())
	if err != nil || !bytes.Equal(shot.Bytes, jpeg) {
		t.Fatalf("snapshot %v %v", shot.Bytes, err)
	}

	receiver, _ := camera.(cameraapi.Receiver)
	if err = receiver.Accept(t.Context(), cameraapi.Snapshot{
		Bytes: jpeg, MediaType: "image/jpeg",
	}); !errors.Is(err, cameraapi.ErrPushNotSupported) {
		t.Fatalf("a sent image: %v", err)
	}
}

// The stream's address decides its formats: RTSP is H.264 or H.265, which the
// device says only once it is dialled, and HTTP is MJPEG. Neither is dialled
// until somebody opens it.
func TestTheStreamAddressDecidesTheFormat(t *testing.T) {
	t.Parallel()

	for address, want := range map[string][]cameraapi.Format{
		"rtsp://user:secret@192.0.2.1/live": {cameraapi.FormatH264AnnexB, cameraapi.FormatH265AnnexB},
		"rtsps://192.0.2.1:7441/live":       {cameraapi.FormatH264AnnexB, cameraapi.FormatH265AnnexB},
		"http://192.0.2.1/stream":           {cameraapi.FormatMJPEG},
	} {
		camera := build(t, map[string]any{"stream_url": address})

		got := camera.Formats()
		if !slices.Equal(got, append([]cameraapi.Format{cameraapi.FormatJPEG}, want...)) {
			t.Errorf("%s: formats %v", address, got)
		}
	}
}

func TestAStreamAddressOfAnotherSchemeIsRefused(t *testing.T) {
	t.Parallel()

	_, err := generic.New(cameraapi.ProviderSpec{
		ID: "front", Type: generic.Type, Config: map[string]any{"stream_url": "ftp://192.0.2.1/x"},
	})
	if !errors.Is(err, generic.ErrStreamScheme) {
		t.Fatalf("got %v", err)
	}
}

// fakeFFmpeg puts a program named ffmpeg first on PATH that writes body to
// standard output.
func fakeFFmpeg(t *testing.T, body string) {
	t.Helper()

	dir := t.TempDir()
	script := "#!/bin/sh\n" + body + "\n"

	if err := os.WriteFile(filepath.Join(dir, "ffmpeg"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}

	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
}

// stream stands in for the camera's RTSP stream.
type stream struct{}

func (stream) Formats() []cameraapi.Format { return []cameraapi.Format{cameraapi.FormatH264AnnexB} }

func (stream) Open(context.Context, cameraapi.Format) (cameraapi.Stream, error) {
	return cameraapi.Stream{Body: io.NopCloser(strings.NewReader("video")), MediaType: "video/h264"}, nil
}

// A camera that sends nothing and has an RTSP stream shows a frame of the
// stream, until it sends an image of its own.
func TestACameraThatSendsNothingShowsAFrameOfItsRTSPStream(t *testing.T) {
	fakeFFmpeg(t, `printf '\377\330\377\340\002\377\331'`)

	camera := build(t, map[string]any{"stream_url": "rtsp://10.0.0.5:7447/live"})
	if !generic.StillsFrom(camera, stream{}) {
		t.Fatal("the camera takes no stills from its RTSP stream")
	}

	shot, err := camera.Snapshot(t.Context())
	if err != nil || !bytes.Equal(shot.Bytes, []byte{0xFF, 0xD8, 0xFF, 0xE0, 0x02, 0xFF, 0xD9}) {
		t.Fatalf("snapshot from the stream: %v %v", shot.Bytes, err)
	}

	receiver, ok := camera.(cameraapi.Receiver)
	if !ok {
		t.Fatal("the camera takes no image")
	}

	if err = receiver.Accept(t.Context(), cameraapi.Snapshot{
		Bytes: jpeg, MediaType: "image/jpeg", Taken: time.Now(),
	}); err != nil {
		t.Fatal(err)
	}

	if shot, err = camera.Snapshot(t.Context()); err != nil || !bytes.Equal(shot.Bytes, jpeg) {
		t.Fatalf("snapshot after an image was sent: %v %v", shot.Bytes, err)
	}
}

// Without ffmpeg, and for a camera whose images are fetched, nothing changes.
func TestAStreamFrameNeedsFFmpegAndNoSnapshotAddress(t *testing.T) {
	t.Setenv("PATH", t.TempDir())

	camera := build(t, map[string]any{"stream_url": "rtsp://10.0.0.5:7447/live"})
	if _, err := camera.Snapshot(t.Context()); !errors.Is(err, cameraapi.ErrNoFrame) {
		t.Fatalf("without ffmpeg: %v", err)
	}

	if generic.StillsFrom(camera, stream{}) {
		t.Fatal("without ffmpeg the camera takes stills from its stream")
	}

	fakeFFmpeg(t, "exit 1")

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "image/jpeg")
		_, _ = w.Write(jpeg)
	}))
	t.Cleanup(server.Close)

	fetched := build(t, map[string]any{"snapshot_url": server.URL, "stream_url": "rtsp://10.0.0.5:7447/live"})
	if generic.StillsFrom(fetched, stream{}) {
		t.Fatal("a camera whose images are fetched takes stills from its stream")
	}

	shot, err := fetched.Snapshot(t.Context())
	if err != nil || !bytes.Equal(shot.Bytes, jpeg) {
		t.Fatalf("a fetched image: %v %v", shot.Bytes, err)
	}
}
