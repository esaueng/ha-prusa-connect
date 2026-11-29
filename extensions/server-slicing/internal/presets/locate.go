package presets

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"sync"
	"time"
)

// VendorFile is the bundle the module reads, the one of Prusa Research.
const VendorFile = "PrusaResearch.ini"

// ErrNoBundle reports a slicer whose vendor bundle the module cannot find.
var ErrNoBundle = errors.New("the installed PrusaSlicer has no vendor bundle the module can read")

// resourceDirs are where a PrusaSlicer build keeps its profiles, from the
// folder of its executable: resources/ beside it in the Windows and Linux
// archives, ../Resources in a macOS app, and share/ in a Linux package.
var resourceDirs = []string{ //nolint:gochecknoglobals // a fixed list.
	"resources/profiles",
	"../resources/profiles",
	"../Resources/profiles",
	"../share/PrusaSlicer/profiles",
	"../share/prusa-slicer/profiles",
	"../../resources/profiles",
}

// Locate finds the vendor bundle a PrusaSlicer build ships beside its
// executable.
func Locate(binary string) (string, bool) {
	if resolved, err := filepath.EvalSymlinks(binary); err == nil {
		binary = resolved
	}

	dir := filepath.Dir(binary)

	for _, candidate := range resourceDirs {
		path := filepath.Join(dir, filepath.FromSlash(candidate), VendorFile)
		if info, err := os.Stat(path); err == nil && info.Mode().IsRegular() {
			return path, true
		}
	}

	return "", false
}

// appImageExtract is the argument that tells an AppImage to unpack the files
// of its image that match a pattern into squashfs-root.
const appImageExtract = "--appimage-extract"

// extractTimeout bounds one AppImage extraction.
const extractTimeout = 2 * time.Minute

// Extract unpacks the vendor bundle from an AppImage into dir, which it
// makes, and answers the path of the bundle there. An AppImage keeps its
// files inside itself, so Locate finds nothing beside it.
func Extract(ctx context.Context, appImage, dir string) (string, error) {
	if err := os.MkdirAll(dir, 0o750); err != nil {
		return "", fmt.Errorf("make the folder for the vendor bundle: %w", err)
	}

	ctx, cancel := context.WithTimeout(ctx, extractTimeout)
	defer cancel()

	command := exec.CommandContext(
		ctx,
		appImage,
		appImageExtract,
		"*/profiles/"+VendorFile,
	)
	command.Dir = dir

	var output bytes.Buffer

	command.Stdout, command.Stderr = &output, &output

	if err := command.Run(); err != nil {
		return "", fmt.Errorf("%w: the AppImage did not unpack it: %w", ErrNoBundle, err)
	}

	found, ok := extracted(dir)
	if !ok {
		return "", fmt.Errorf("%w: the AppImage holds no profiles/%s", ErrNoBundle, VendorFile)
	}

	return found, nil
}

// extracted finds the bundle an earlier Extract unpacked into dir.
func extracted(dir string) (string, bool) {
	var found string

	err := filepath.WalkDir(filepath.Join(dir, "squashfs-root"), func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}

		if entry.Type().IsRegular() && entry.Name() == VendorFile && filepath.Base(filepath.Dir(path)) == "profiles" {
			found = path

			return fs.SkipAll
		}

		return nil
	})

	return found, err == nil && found != ""
}

// Library reads the vendor bundle of each installed slicer once and keeps it
// while the file is unchanged.
type Library struct {
	// Dir holds the bundles unpacked from AppImages, one folder each.
	Dir string

	mu   sync.Mutex
	held map[string]cached
	// unpacking is held while an AppImage is unpacked, so two first
	// requests never unpack into one folder.
	unpacking sync.Mutex
}

type cached struct {
	size    int64
	modTime time.Time
	bundle  *Bundle
}

// Bundle answers the vendor bundle of a slicer, from its executable and the
// arguments it runs with.
func (l *Library) Bundle(ctx context.Context, binary string, args []string) (*Bundle, error) {
	path, found := Locate(binary)
	if !found && slices.Contains(args, "--appimage-extract-and-run") && l.Dir != "" {
		var err error
		if path, err = l.unpacked(ctx, binary); err != nil {
			return nil, err
		}
	} else if !found {
		return nil, fmt.Errorf("%w: no profiles/%s beside %s", ErrNoBundle, VendorFile, filepath.Base(binary))
	}

	return l.read(path)
}

// unpacked answers the bundle of an AppImage, unpacked once. The folder is
// named by the AppImage's path, size, times and inode, so an AppImage
// replaced at the same path is unpacked again. It is unpacked into a folder of its own
// and renamed into place whole, so no request reads half of it.
func (l *Library) unpacked(ctx context.Context, binary string) (string, error) {
	info, err := os.Stat(binary)
	if err != nil {
		return "", fmt.Errorf("%w: %w", ErrNoBundle, err)
	}

	// The inode and the change time tell apart a file replaced at the same
	// path with the same size and modification time.
	inode, changed := identity(info)
	sum := sha256.Sum256(fmt.Appendf(nil, "%s\x00%d\x00%d\x00%d\x00%d",
		binary, info.Size(), info.ModTime().UnixNano(), inode, changed))
	dir := filepath.Join(l.Dir, hex.EncodeToString(sum[:8]))

	if path, found := extracted(dir); found {
		return path, nil
	}

	l.unpacking.Lock()
	defer l.unpacking.Unlock()

	if path, found := extracted(dir); found {
		return path, nil
	}

	if err = os.MkdirAll(l.Dir, 0o750); err != nil {
		return "", fmt.Errorf("make the folder for the vendor bundles: %w", err)
	}

	work, err := os.MkdirTemp(l.Dir, "unpacking-")
	if err != nil {
		return "", fmt.Errorf("make the folder for the vendor bundle: %w", err)
	}

	defer func() { _ = os.RemoveAll(work) }() // what is left when the rename did not take it

	if _, err = Extract(ctx, binary, work); err != nil {
		return "", err
	}

	// A folder left by a run that stopped halfway is replaced.
	if err = os.RemoveAll(dir); err != nil {
		return "", fmt.Errorf("clear the folder for the vendor bundle: %w", err)
	}

	if err = os.Rename(work, dir); err != nil {
		return "", fmt.Errorf("keep the vendor bundle: %w", err)
	}

	path, found := extracted(dir)
	if !found {
		return "", fmt.Errorf("%w: the AppImage holds no profiles/%s", ErrNoBundle, VendorFile)
	}

	return path, nil
}

func (l *Library) read(path string) (*Bundle, error) {
	info, err := os.Stat(path)
	if err != nil {
		return nil, fmt.Errorf("%w: %w", ErrNoBundle, err)
	}

	l.mu.Lock()
	defer l.mu.Unlock()

	if held, ok := l.held[path]; ok && held.size == info.Size() && held.modTime.Equal(info.ModTime()) {
		return held.bundle, nil
	}

	file, err := os.Open(path)
	if err != nil {
		return nil, fmt.Errorf("%w: %w", ErrNoBundle, err)
	}

	defer func() { _ = file.Close() }() // read-only

	bundle, err := Parse(file, "PrusaResearch")
	if err != nil {
		return nil, err
	}

	if l.held == nil {
		l.held = map[string]cached{}
	}

	l.held[path] = cached{size: info.Size(), modTime: info.ModTime(), bundle: bundle}

	return bundle, nil
}
