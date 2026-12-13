package firmware

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

const (
	// MaxImageBytes is the largest firmware file this package downloads. The
	// largest Buddy build is about 4 MiB.
	MaxImageBytes = 16 << 20

	// maxRedirects bounds the redirects of one download. GitHub answers a
	// release download with one.
	maxRedirects = 5
	// keptFor is how long a downloaded image stays in the folder after it was
	// last written.
	keptFor = 7 * 24 * time.Hour

	privateDir  = 0o700
	imageSuffix = ".bbf"
	partPrefix  = ".download-"
)

var (
	// ErrSource reports an image address that is not an HTTPS download of the
	// official repository.
	ErrSource = errors.New("firmware: the image is not an official download")
	// ErrImage reports a downloaded file whose size or digest is not the one
	// the catalogue declared.
	ErrImage = errors.New("firmware: the downloaded image failed verification")
	// ErrDownload reports a download that did not complete.
	ErrDownload = errors.New("firmware: the image could not be downloaded")
)

// Fetch returns the path of a copy of the image in dir whose SHA-256 is the
// digest the catalogue declared. A copy already in dir is hashed again before
// it is used, and one that does not match is removed and downloaded again.
//
// The download goes over HTTPS only, from the catalogue's hosts only, redirects
// included, and stops at the size the catalogue declared. A file that does not
// match is never renamed into place, so a path this returns always names a
// verified file.
func (c *Catalogue) Fetch(ctx context.Context, image Image, dir string) (string, error) {
	if err := c.checkImage(image); err != nil {
		return "", err
	}

	if err := os.MkdirAll(dir, privateDir); err != nil {
		return "", fmt.Errorf("firmware: create %s: %w", dir, err)
	}

	final := filepath.Join(dir, image.SHA256+imageSuffix)

	if sum, size, err := hashFile(final); err == nil {
		if sum == image.SHA256 && size == image.Size {
			return final, nil
		}

		if err = os.Remove(final); err != nil {
			return "", fmt.Errorf("firmware: remove a copy that does not match: %w", err)
		}
	}

	if err := c.download(ctx, image, dir, final); err != nil {
		return "", err
	}

	prune(dir, final)

	return final, nil
}

func (c *Catalogue) checkImage(image Image) error {
	if digestOf(sha256Prefix+image.SHA256) != image.SHA256 || image.SHA256 == "" {
		return fmt.Errorf("%w: %q has no SHA-256 digest to check it against", ErrSource, image.Name)
	}

	if image.Size <= 0 || image.Size > MaxImageBytes {
		return fmt.Errorf("%w: %q declares %d bytes, and an image is 1 to %d bytes",
			ErrSource, image.Name, image.Size, MaxImageBytes)
	}

	return c.checkSource(image.URL)
}

func (c *Catalogue) download(ctx context.Context, image Image, dir, final string) error {
	part, err := os.CreateTemp(dir, partPrefix+"*")
	if err != nil {
		return fmt.Errorf("firmware: create a file to download into: %w", err)
	}

	keep := false

	defer func() {
		if !keep {
			_ = os.Remove(part.Name()) // the download failed; what it wrote is not used.
		}
	}()

	sum, written, err := c.copyImage(ctx, image, part)

	// Close is checked: on a full disk it is where the failure is reported.
	if closeErr := part.Close(); err == nil && closeErr != nil {
		err = fmt.Errorf("firmware: write the image: %w", closeErr)
	}

	if err != nil {
		return err
	}

	if written != image.Size {
		return fmt.Errorf("%w: %d bytes arrived and %d were declared", ErrImage, written, image.Size)
	}

	if sum != image.SHA256 {
		return fmt.Errorf("%w: the SHA-256 is %s and %s was declared", ErrImage, sum, image.SHA256)
	}

	if err = os.Rename(part.Name(), final); err != nil {
		return fmt.Errorf("firmware: keep the image: %w", err)
	}

	keep = true

	return nil
}

// copyImage streams the image into to and returns its digest and length. It
// reads at most one byte past the declared size, so a longer file is caught
// without reading all of it.
func (c *Catalogue) copyImage(ctx context.Context, image Image, to *os.File) (string, int64, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, image.URL, nil)
	if err != nil {
		return "", 0, fmt.Errorf("%w: %w", ErrDownload, err)
	}

	request.Header.Set("Accept", "application/octet-stream")

	client := *c.client()
	client.CheckRedirect = func(next *http.Request, via []*http.Request) error {
		if len(via) >= maxRedirects {
			return fmt.Errorf("%w: more than %d redirects", ErrSource, maxRedirects)
		}

		return c.checkHost(next.URL)
	}

	response, err := client.Do(request)
	if err != nil {
		if errors.Is(err, ErrSource) {
			return "", 0, err
		}

		return "", 0, fmt.Errorf("%w: %w", ErrDownload, err)
	}

	defer func() { _ = response.Body.Close() }()

	if response.StatusCode != http.StatusOK {
		return "", 0, fmt.Errorf("%w: the server answered %s", ErrDownload, response.Status)
	}

	hash := sha256.New()

	written, err := io.Copy(io.MultiWriter(to, hash), io.LimitReader(response.Body, image.Size+1))
	if err != nil {
		return "", written, fmt.Errorf("%w: %w", ErrDownload, err)
	}

	if err = to.Sync(); err != nil {
		return "", written, fmt.Errorf("firmware: write the image: %w", err)
	}

	return hex.EncodeToString(hash.Sum(nil)), written, nil
}

// hashFile returns the SHA-256 and length of a file. It reads at most one byte
// past MaxImageBytes.
func hashFile(path string) (string, int64, error) {
	file, err := os.Open(path)
	if err != nil {
		return "", 0, fmt.Errorf("firmware: open %s: %w", filepath.Base(path), err)
	}

	defer func() { _ = file.Close() }() // read only; nothing to report.

	hash := sha256.New()

	size, err := io.Copy(hash, io.LimitReader(file, MaxImageBytes+1))
	if err != nil {
		return "", 0, fmt.Errorf("firmware: read %s: %w", filepath.Base(path), err)
	}

	return hex.EncodeToString(hash.Sum(nil)), size, nil
}

// prune removes images and unfinished downloads older than a week, except the
// one just fetched. A failure leaves the file for the next fetch to try.
func prune(dir, keep string) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}

	cutoff := time.Now().Add(-keptFor)

	for _, entry := range entries {
		name := entry.Name()
		path := filepath.Join(dir, name)

		if path == keep || entry.IsDir() ||
			(!strings.HasSuffix(name, imageSuffix) && !strings.HasPrefix(name, partPrefix)) {
			continue
		}

		info, infoErr := entry.Info()
		if infoErr != nil || info.ModTime().After(cutoff) {
			continue
		}

		_ = os.Remove(path) // best effort; the next fetch tries again.
	}
}
