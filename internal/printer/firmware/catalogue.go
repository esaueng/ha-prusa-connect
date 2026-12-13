package firmware

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	// DefaultRepository is where Prusa publishes the Buddy firmware.
	DefaultRepository = "prusa3d/Prusa-Firmware-Buddy"
	// DefaultAPI is the GitHub REST API the catalogue is read from.
	DefaultAPI = "https://api.github.com"

	// catalogueMaxBytes bounds one answer of the release list. A page of
	// thirty releases with a dozen files each is far below it.
	catalogueMaxBytes = 4 << 20
	// cataloguePage is how many releases are read. The newest build of every
	// lineup is among the most recent releases.
	cataloguePage = 30
	// catalogueFresh is how long one reading of the catalogue answers. GitHub
	// limits how often one address may read its API without a token.
	catalogueFresh = time.Hour
	// catalogueRetry is how long a read that failed holds back the next one.
	catalogueRetry = 5 * time.Minute
	// requestTimeout bounds one request to GitHub, the download included.
	requestTimeout = 2 * time.Minute

	sha256Prefix = "sha256:"
	sha256Hex    = 64
)

// ErrCatalogue reports a release list that could not be read.
var ErrCatalogue = errors.New("firmware: the release list could not be read")

// Release is one published firmware release.
type Release struct {
	Version     string
	URL         string
	PublishedAt time.Time
	Draft       bool
	Prerelease  bool
	Images      []Image
}

// Image is one firmware file of a release.
type Image struct {
	// Version is the release version, such as "8.0.3".
	Version string
	// Name is the file name, such as "MK4_MK4S_MK3.9_MK3.9S_firmware_8.0.3.bbf".
	Name string
	// URL is where the file is downloaded from.
	URL string
	// Size is the file's length in bytes, as GitHub declares it.
	Size int64
	// SHA256 is the lowercase hex digest GitHub computed when the file was
	// uploaded. An image without one is never offered.
	SHA256 string
	// ReleaseURL is the page of the release, with its notes.
	ReleaseURL string
	// PublishedAt is when the release was published.
	PublishedAt time.Time
}

// Catalogue reads the firmware releases from GitHub and keeps the answer for
// an hour. The zero value reads DefaultRepository from DefaultAPI.
type Catalogue struct {
	// API is the GitHub REST API root. Tests point it at a local server.
	API string
	// Repository is owner/name.
	Repository string
	// Client sends the requests. Nil uses a client with a timeout.
	Client *http.Client
	// Hosts are the hosts an image may be downloaded from, redirects
	// included. Nil allows GitHub's own.
	Hosts []string

	mu      sync.Mutex
	read    time.Time
	cached  []Release
	reading chan struct{}
	// failed is when the last read failed, and failure what it failed with.
	failed  time.Time
	failure error
}

// Releases returns the release list, read again when the copy held is older
// than an hour. Two callers at once share one request. A read that failed is
// not tried again for catalogueRetry, so a GitHub that refuses, such as on a
// rate limit, is asked once and not once per caller. Meanwhile the copy held,
// if any, is answered even when it is older than an hour: every image is
// still checked against its digest when it is downloaded.
func (c *Catalogue) Releases(ctx context.Context) ([]Release, error) {
	for {
		c.mu.Lock()

		if c.cached != nil && time.Since(c.read) < catalogueFresh {
			releases := c.cached
			c.mu.Unlock()

			return releases, nil
		}

		if c.failure != nil && time.Since(c.failed) < catalogueRetry {
			releases, err := c.cached, c.failure
			c.mu.Unlock()

			if releases != nil {
				return releases, nil
			}

			return nil, err
		}

		if wait := c.reading; wait != nil {
			c.mu.Unlock()

			select {
			case <-wait:
				continue
			case <-ctx.Done():
				return nil, fmt.Errorf("%w: %w", ErrCatalogue, ctx.Err())
			}
		}

		done := make(chan struct{})
		c.reading = done
		c.mu.Unlock()

		releases, err := c.fetch(ctx)

		c.mu.Lock()

		switch {
		case err == nil:
			c.cached, c.read, c.failure = releases, time.Now(), nil
		case ctx.Err() == nil:
			// A caller who left is no answer from GitHub, so only a read
			// that failed on its own holds the others back.
			c.failed, c.failure = time.Now(), err
		}

		if err != nil && ctx.Err() == nil && c.cached != nil {
			releases, err = c.cached, nil
		}

		c.reading = nil
		close(done)
		c.mu.Unlock()

		return releases, err
	}
}

// githubRelease is the part of one GitHub release this package reads.
type githubRelease struct {
	TagName     string        `json:"tag_name"`
	HTMLURL     string        `json:"html_url"`
	Draft       bool          `json:"draft"`
	Prerelease  bool          `json:"prerelease"`
	PublishedAt time.Time     `json:"published_at"`
	Assets      []githubAsset `json:"assets"`
}

type githubAsset struct {
	Name        string `json:"name"`
	Size        int64  `json:"size"`
	Digest      string `json:"digest"`
	DownloadURL string `json:"browser_download_url"`
}

func (c *Catalogue) fetch(ctx context.Context) ([]Release, error) {
	repository := c.repository()
	if strings.Count(repository, "/") != 1 || strings.Contains(repository, "..") {
		return nil, fmt.Errorf("%w: repository %q is not owner/name", ErrCatalogue, repository)
	}

	endpoint := strings.TrimRight(c.api(), "/") + "/repos/" + repository +
		"/releases?per_page=" + strconv.Itoa(cataloguePage)

	request, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, fmt.Errorf("%w: %w", ErrCatalogue, err)
	}

	request.Header.Set("Accept", "application/vnd.github+json")
	request.Header.Set("X-Github-Api-Version", "2022-11-28")

	response, err := c.client().Do(request)
	if err != nil {
		return nil, fmt.Errorf("%w: %w", ErrCatalogue, err)
	}

	defer func() { _ = response.Body.Close() }()

	if response.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("%w: GitHub answered %s", ErrCatalogue, response.Status)
	}

	body, err := io.ReadAll(io.LimitReader(response.Body, catalogueMaxBytes+1))
	if err != nil {
		return nil, fmt.Errorf("%w: %w", ErrCatalogue, err)
	}

	if len(body) > catalogueMaxBytes {
		return nil, fmt.Errorf("%w: the answer is longer than %d bytes", ErrCatalogue, catalogueMaxBytes)
	}

	var raw []githubRelease
	if err = json.Unmarshal(body, &raw); err != nil {
		return nil, fmt.Errorf("%w: %w", ErrCatalogue, err)
	}

	return c.releasesOf(raw), nil
}

// releasesOf keeps the images whose address this catalogue would download
// from, and reads each digest. An image with no readable digest keeps an empty
// one and is never chosen.
func (c *Catalogue) releasesOf(raw []githubRelease) []Release {
	releases := make([]Release, 0, len(raw))

	for _, entry := range raw {
		release := Release{
			Version:     strings.TrimPrefix(entry.TagName, "v"),
			URL:         entry.HTMLURL,
			Draft:       entry.Draft,
			Prerelease:  entry.Prerelease,
			PublishedAt: entry.PublishedAt,
		}

		for _, asset := range entry.Assets {
			if c.checkSource(asset.DownloadURL) != nil {
				continue
			}

			release.Images = append(release.Images, Image{
				Name:   asset.Name,
				URL:    asset.DownloadURL,
				Size:   asset.Size,
				SHA256: digestOf(asset.Digest),
			})
		}

		releases = append(releases, release)
	}

	return releases
}

// digestOf reads GitHub's "sha256:<hex>", and is empty for anything else.
func digestOf(digest string) string {
	sum, found := strings.CutPrefix(digest, sha256Prefix)
	if !found || len(sum) != sha256Hex {
		return ""
	}

	sum = strings.ToLower(sum)
	if _, err := hex.DecodeString(sum); err != nil {
		return ""
	}

	return sum
}

// checkSource refuses an image address that is not HTTPS on an allowed host,
// or that is not a download of this catalogue's own repository.
func (c *Catalogue) checkSource(raw string) error {
	parsed, err := url.Parse(raw)
	if err != nil {
		return fmt.Errorf("%w: %w", ErrSource, err)
	}

	if err = c.checkHost(parsed); err != nil {
		return err
	}

	if !strings.HasPrefix(parsed.EscapedPath(), "/"+c.repository()+"/releases/download/") {
		return fmt.Errorf("%w: %s is not a release download of %s", ErrSource, parsed.Redacted(), c.repository())
	}

	return nil
}

func (c *Catalogue) checkHost(target *url.URL) error {
	if target.Scheme != "https" || target.User != nil {
		return fmt.Errorf("%w: %s is not plain HTTPS", ErrSource, target.Redacted())
	}

	for _, host := range c.hosts() {
		if strings.EqualFold(target.Hostname(), host) {
			return nil
		}
	}

	return fmt.Errorf("%w: %s is not a host firmware is downloaded from", ErrSource, target.Hostname())
}

func (c *Catalogue) api() string {
	if c.API == "" {
		return DefaultAPI
	}

	return c.API
}

func (c *Catalogue) repository() string {
	if c.Repository == "" {
		return DefaultRepository
	}

	return c.Repository
}

func (c *Catalogue) hosts() []string {
	if c.Hosts == nil {
		return []string{
			"github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com",
		}
	}

	return c.Hosts
}

func (c *Catalogue) client() *http.Client {
	if c.Client != nil {
		return c.Client
	}

	return &http.Client{Timeout: requestTimeout}
}
