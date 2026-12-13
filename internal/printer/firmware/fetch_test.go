package firmware

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
)

const downloadPath = "/" + DefaultRepository + "/releases/download/v8.0.3/MK4_firmware_8.0.3.bbf"

// rig is a local HTTPS server that stands in for both the API and the
// download host.
type rig struct {
	server    *httptest.Server
	catalogue *Catalogue
	body      []byte
	served    atomic.Int32
}

func newRig(t *testing.T, body []byte, handler http.HandlerFunc) *rig {
	t.Helper()

	r := &rig{body: body}

	r.server = httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.URL.Path != downloadPath {
			http.NotFound(w, req)

			return
		}

		r.served.Add(1)

		if handler != nil {
			handler(w, req)

			return
		}

		_, _ = w.Write(r.body)
	}))
	t.Cleanup(r.server.Close)

	host, err := url.Parse(r.server.URL)
	if err != nil {
		t.Fatal(err)
	}

	r.catalogue = &Catalogue{API: r.server.URL, Client: r.server.Client(), Hosts: []string{host.Hostname()}}

	return r
}

func (r *rig) image() Image {
	sum := sha256.Sum256(r.body)

	return Image{
		Version: "8.0.3",
		Name:    "MK4_firmware_8.0.3.bbf",
		URL:     r.server.URL + downloadPath,
		Size:    int64(len(r.body)),
		SHA256:  hex.EncodeToString(sum[:]),
	}
}

func TestFetchKeepsOnlyAVerifiedImage(t *testing.T) {
	t.Parallel()

	r := newRig(t, []byte("a firmware image"), nil)
	dir := t.TempDir()

	path, err := r.catalogue.Fetch(t.Context(), r.image(), dir)
	if err != nil {
		t.Fatal(err)
	}

	got, err := os.ReadFile(path)
	if err != nil || string(got) != "a firmware image" {
		t.Fatalf("read %s = %q, %v", path, got, err)
	}

	// A second fetch uses the copy and downloads nothing.
	if _, err = r.catalogue.Fetch(t.Context(), r.image(), dir); err != nil {
		t.Fatal(err)
	}

	if served := r.served.Load(); served != 1 {
		t.Errorf("the image was downloaded %d times, want once", served)
	}
}

func TestFetchDownloadsAgainOverACopyThatChanged(t *testing.T) {
	t.Parallel()

	r := newRig(t, []byte("a firmware image"), nil)
	dir := t.TempDir()

	path, err := r.catalogue.Fetch(t.Context(), r.image(), dir)
	if err != nil {
		t.Fatal(err)
	}

	if err = os.WriteFile(path, []byte("a firmware imagf"), 0o600); err != nil {
		t.Fatal(err)
	}

	if _, err = r.catalogue.Fetch(t.Context(), r.image(), dir); err != nil {
		t.Fatal(err)
	}

	got, err := os.ReadFile(path)
	if err != nil || string(got) != "a firmware image" {
		t.Fatalf("the changed copy was used: %q, %v", got, err)
	}
}

func TestFetchRefusesAnImageThatDoesNotMatch(t *testing.T) {
	t.Parallel()

	cases := []struct {
		name   string
		served []byte
		want   error
	}{
		{name: "another file of the same length", served: []byte("a firmware imagf"), want: ErrImage},
		{name: "a shorter file", served: []byte("a firmware"), want: ErrImage},
		{name: "a longer file", served: []byte("a firmware image and more"), want: ErrImage},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()

			r := newRig(t, []byte("a firmware image"), func(w http.ResponseWriter, _ *http.Request) {
				_, _ = w.Write(tc.served)
			})
			dir := t.TempDir()

			if _, err := r.catalogue.Fetch(t.Context(), r.image(), dir); !errors.Is(err, tc.want) {
				t.Fatalf("Fetch = %v, want %v", err, tc.want)
			}

			assertEmpty(t, dir)
		})
	}
}

func TestFetchRefusesASourceThatIsNotOfficial(t *testing.T) {
	t.Parallel()

	r := newRig(t, []byte("a firmware image"), nil)

	cases := []struct {
		name  string
		image func(Image) Image
	}{
		{name: "plain HTTP", image: func(i Image) Image {
			i.URL = "http" + i.URL[len("https"):]

			return i
		}},
		{name: "another host", image: func(i Image) Image {
			i.URL = "https://example.com" + downloadPath

			return i
		}},
		{name: "another repository", image: func(i Image) Image {
			i.URL = r.server.URL + "/someone/fork/releases/download/v8.0.3/MK4_firmware_8.0.3.bbf"

			return i
		}},
		{name: "no digest", image: func(i Image) Image {
			i.SHA256 = ""

			return i
		}},
		{name: "a digest in upper case", image: func(i Image) Image {
			i.SHA256 = "A" + i.SHA256[1:]

			return i
		}},
		{name: "a size over the limit", image: func(i Image) Image {
			i.Size = MaxImageBytes + 1

			return i
		}},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()

			dir := t.TempDir()
			if _, err := r.catalogue.Fetch(t.Context(), tc.image(r.image()), dir); !errors.Is(err, ErrSource) {
				t.Fatalf("Fetch = %v, want %v", err, ErrSource)
			}
		})
	}

	if served := r.served.Load(); served != 0 {
		t.Errorf("a refused image was requested %d times", served)
	}
}

func TestFetchRefusesARedirectOffTheAllowedHosts(t *testing.T) {
	t.Parallel()

	r := newRig(t, []byte("a firmware image"), func(w http.ResponseWriter, req *http.Request) {
		http.Redirect(w, req, "https://example.com/firmware.bbf", http.StatusFound)
	})
	dir := t.TempDir()

	if _, err := r.catalogue.Fetch(t.Context(), r.image(), dir); !errors.Is(err, ErrSource) {
		t.Fatalf("Fetch = %v, want %v", err, ErrSource)
	}

	assertEmpty(t, dir)
}

func TestReleasesReadsTheCatalogueOnceAnHour(t *testing.T) {
	t.Parallel()

	var reads atomic.Int32

	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		reads.Add(1)

		if req.URL.Path != "/repos/"+DefaultRepository+"/releases" {
			http.NotFound(w, req)

			return
		}

		_ = json.NewEncoder(w).Encode([]githubRelease{{
			TagName: "v8.0.3",
			Assets: []githubAsset{
				{
					Name: "MK4_firmware_8.0.3.bbf", Size: 3,
					Digest:      "sha256:" + digestA,
					DownloadURL: "https://github.com" + downloadPath,
				},
				{
					Name: "XL_firmware_8.0.3.bbf", Size: 3,
					Digest:      "md5:00",
					DownloadURL: "https://github.com" + downloadPath,
				},
				{
					Name: "MINI_firmware_8.0.3.bbf", Size: 3,
					Digest:      "sha256:" + digestA,
					DownloadURL: "https://example.com" + downloadPath,
				},
			},
		}})
	}))
	t.Cleanup(server.Close)

	catalogue := &Catalogue{API: server.URL, Client: server.Client()}

	for range 2 {
		releases, err := catalogue.Releases(t.Context())
		if err != nil {
			t.Fatal(err)
		}

		if len(releases) != 1 || releases[0].Version != "8.0.3" || len(releases[0].Images) != 2 {
			t.Fatalf("releases = %+v", releases)
		}

		if releases[0].Images[0].SHA256 != digestA || releases[0].Images[1].SHA256 != "" {
			t.Errorf("digests = %q, %q", releases[0].Images[0].SHA256, releases[0].Images[1].SHA256)
		}
	}

	if got := reads.Load(); got != 1 {
		t.Errorf("the catalogue was read %d times, want once", got)
	}
}

// A GitHub that refuses, such as on a rate limit, is asked once, however many
// callers want the list at that moment and just after it.
func TestReleasesReportsAFailedReadAndHoldsBackTheNext(t *testing.T) {
	t.Parallel()

	var reads atomic.Int32

	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		reads.Add(1)
		http.Error(w, "rate limited", http.StatusForbidden)
	}))
	t.Cleanup(server.Close)

	catalogue := &Catalogue{API: server.URL, Client: server.Client()}

	var callers sync.WaitGroup

	for range 10 {
		callers.Go(func() {
			if _, err := catalogue.Releases(t.Context()); !errors.Is(err, ErrCatalogue) {
				t.Errorf("Releases = %v, want %v", err, ErrCatalogue)
			}
		})
	}

	callers.Wait()

	if _, err := catalogue.Releases(t.Context()); !errors.Is(err, ErrCatalogue) {
		t.Fatalf("Releases = %v, want %v", err, ErrCatalogue)
	}

	if got := reads.Load(); got != 1 {
		t.Errorf("GitHub was asked %d times after it refused, want once", got)
	}
}

// A refresh that fails answers the list read before it, whose images are
// still checked against their digests when downloaded.
func TestReleasesAnswersTheCopyHeldWhenARefreshFails(t *testing.T) {
	t.Parallel()

	var refuse atomic.Bool

	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if refuse.Load() {
			http.Error(w, "rate limited", http.StatusForbidden)

			return
		}

		_ = json.NewEncoder(w).Encode([]githubRelease{{TagName: "v8.0.3"}})
	}))
	t.Cleanup(server.Close)

	catalogue := &Catalogue{API: server.URL, Client: server.Client()}

	if _, err := catalogue.Releases(t.Context()); err != nil {
		t.Fatal(err)
	}

	refuse.Store(true)

	catalogue.mu.Lock()
	catalogue.read = catalogue.read.Add(-2 * catalogueFresh)
	catalogue.mu.Unlock()

	for range 2 {
		releases, err := catalogue.Releases(t.Context())
		if err != nil || len(releases) != 1 {
			t.Fatalf("Releases = %+v, %v, want the copy held", releases, err)
		}
	}
}

func assertEmpty(t *testing.T, dir string) {
	t.Helper()

	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}

	for _, entry := range entries {
		t.Errorf("%s was left in the folder", filepath.Join(dir, entry.Name()))
	}
}
