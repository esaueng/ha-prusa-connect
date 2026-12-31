package detector

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"image"
	"image/color"
	"image/draw"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// published serves the small models of testdata, and answers the release that
// names them. A hand on the server may change what it answers.
func published(t *testing.T, serve http.HandlerFunc) Release {
	t.Helper()

	files := http.FileServer(http.Dir("../../testdata"))
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if serve != nil {
			serve(w, r)

			return
		}

		files.ServeHTTP(w, r)
	}))
	t.Cleanup(server.Close)

	file := func(name string) File {
		data, err := os.ReadFile(filepath.Join("../../testdata", name))
		if err != nil {
			t.Fatal(err)
		}

		sum := sha256.Sum256(data)

		return File{URL: server.URL + "/" + name, Size: int64(len(data)), SHA256: hex.EncodeToString(sum[:])}
	}

	return Release{Name: "test", Main: file("main.onnx"), Screen: file("screen.onnx"), Verify: file("verify.onnx")}
}

func open(t *testing.T, dir string, release Release) *Detector {
	t.Helper()

	d, err := Open(Config{
		Dir:     dir,
		Release: release,
		Client:  NewHTTPClient(),
		Workers: 2,
		Idle:    time.Minute,
		Log:     slog.New(slog.DiscardHandler),
	})
	if err != nil {
		t.Fatal(err)
	}

	return d
}

// settled waits for the download to end.
func settled(t *testing.T, d *Detector) Status {
	t.Helper()

	for deadline := time.Now().Add(10 * time.Second); time.Now().Before(deadline); time.Sleep(5 * time.Millisecond) {
		if s := d.Status(); s.Phase != Downloading {
			return s
		}
	}

	t.Fatal("the download did not end")

	return Status{}
}

func painted(c color.Color) image.Image {
	img := image.NewRGBA(image.Rect(0, 0, 640, 360))
	draw.Draw(img, img.Bounds(), image.NewUniform(c), image.Point{}, draw.Src)

	return img
}

func TestADownloadedDetectorTellsAFailure(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	d := open(t, dir, published(t, nil))

	if s := d.Status(); s.Phase != Missing {
		t.Fatalf("a new folder is %+v", s)
	}

	if _, err := d.Score(t.Context(), painted(color.White)); !errors.Is(err, ErrMissing) {
		t.Fatalf("a look without the models answered %v", err)
	}

	if err := d.Download(t.Context()); err != nil {
		t.Fatal(err)
	}

	if s := settled(t, d); s.Phase != Ready || s.Failed != "" {
		t.Fatalf("the download ended as %+v", s)
	}

	// The same folder is ready after a restart, without another download.
	d = open(t, dir, d.Release())

	red, gray := painted(color.RGBA{R: 255, A: 255}), painted(color.Gray{Y: 128})

	for name, look := range map[string]func(ctx context.Context, img image.Image) (float64, error){
		"score": d.Score, "confirm": d.Confirm,
	} {
		bad, err := look(t.Context(), red)
		if err != nil || bad < 0.99 {
			t.Errorf("%s of a failed print is %v %v", name, bad, err)
		}

		good, err := look(t.Context(), gray)
		if err != nil || good > 0.01 {
			t.Errorf("%s of a good print is %v %v", name, good, err)
		}
	}

	if err := d.Remove(); err != nil {
		t.Fatal(err)
	}

	if left, _ := os.ReadDir(dir); len(left) != 0 || d.Status().Phase != Missing {
		t.Fatalf("after the removal the folder holds %v and the detector is %+v", left, d.Status())
	}
}

func TestAFailedDownloadSaysWhyAndKeepsNothing(t *testing.T) {
	t.Parallel()

	for name, c := range map[string]struct {
		serve http.HandlerFunc
		want  Reason
	}{
		"the server is down": {func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusBadGateway) }, NoAnswer},
		"another file": {func(w http.ResponseWriter, _ *http.Request) {
			_, _ = w.Write([]byte(strings.Repeat("x", 659)))
		}, WrongFile},
		"a longer file": {func(w http.ResponseWriter, _ *http.Request) {
			_, _ = w.Write([]byte(strings.Repeat("x", 1<<20)))
		}, WrongFile},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			dir := t.TempDir()
			d := open(t, dir, published(t, c.serve))

			if err := d.Download(t.Context()); err != nil {
				t.Fatal(err)
			}

			if s := settled(t, d); s.Phase != Missing || s.Failed != c.want {
				t.Fatalf("it ended as %+v", s)
			}

			if left, _ := os.ReadDir(dir); len(left) != 0 {
				t.Fatalf("the folder holds %v", left)
			}
		})
	}
}

func TestADownloadRunsOnceAndStops(t *testing.T) {
	t.Parallel()

	d := open(t, t.TempDir(), published(t, func(_ http.ResponseWriter, r *http.Request) { <-r.Context().Done() }))

	if err := d.Download(t.Context()); err != nil {
		t.Fatal(err)
	}

	if err := d.Download(t.Context()); !errors.Is(err, ErrRunning) {
		t.Fatalf("a second download answered %v", err)
	}

	if err := d.Remove(); err != nil {
		t.Fatal(err)
	}

	if s := settled(t, d); s.Phase != Missing || s.Failed != "" {
		t.Fatalf("a stopped download ended as %+v", s)
	}
}

// A file somebody changed on the disk is not run.
func TestAChangedFileIsMissing(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	release := published(t, nil)
	d := open(t, dir, release)

	if err := d.Download(t.Context()); err != nil {
		t.Fatal(err)
	}

	settled(t, d)

	if err := os.WriteFile(d.path(release.Main), make([]byte, release.Main.Size), fileMode); err != nil {
		t.Fatal(err)
	}

	if s := open(t, dir, release).Status(); s.Phase != Missing {
		t.Fatalf("it is %+v", s)
	}
}

// The addresses and the digests of the real models, held to what a test can
// say without the network.
func TestPrintGuardNamesThreeFilesOverHTTPS(t *testing.T) {
	t.Parallel()

	seen := map[string]bool{}

	for _, f := range PrintGuard().files() {
		if !strings.HasPrefix(f.URL, "https://raw.githubusercontent.com/") || len(f.SHA256) != 64 || f.Size < 1 {
			t.Errorf("%+v", f)
		}

		seen[f.SHA256] = true
	}

	if len(seen) != 3 {
		t.Errorf("%d different files", len(seen))
	}
}
