// Package thumbnails puts the pictures of a plate into the G-code PrusaSlicer
// wrote for it.
//
// A printer shows a picture of a file in its list and while it prints, and it
// reads that picture from the G-code. PrusaSlicer draws the pictures with
// OpenGL, which its command line on a server without a display cannot do, so
// it writes none. The Slicing page draws the plate in the browser at each size
// the printer preset's thumbnails setting names, and stores one PNG per size
// in the project it uploads. This package reads those pictures, writes each in
// the format the setting asks for, and puts them where PrusaSlicer puts its
// own: comment blocks near the top of a text file, or thumbnail blocks after
// the printer metadata of a binary one.
package thumbnails

import (
	"archive/zip"
	"bufio"
	"bytes"
	"errors"
	"fmt"
	"image"
	"image/jpeg"
	"image/png"
	"io"
	"regexp"
	"strconv"
	"strings"
)

// Format is how one picture is encoded.
type Format string

// The formats PrusaSlicer writes and the printers read.
const (
	PNG Format = "png"
	JPG Format = "jpg"
	QOI Format = "qoi"
)

// Size is one picture a printer preset asks for.
type Size struct {
	Width  int    `json:"width"`
	Height int    `json:"height"`
	Format Format `json:"format"`
}

// The bounds on what is read. PrusaSlicer takes pictures of at most 2048 by
// 2048, and no printer profile asks for more than five.
const (
	MaxSizes     = 8
	MaxSide      = 2048
	maxPictureMB = 4
	// maxEntryBytes bounds one PNG the project carries.
	maxEntryBytes = maxPictureMB << 20
	// maxConfigBytes bounds the project's own settings file, read for its
	// thumbnails line alone.
	maxConfigBytes = 4 << 20
	// configLineBytes and maxConfigLineBytes bound one line of it.
	configLineBytes    = 64 << 10
	maxConfigLineBytes = 1 << 20
)

// Folder is where the page stores the pictures in a project, one PNG per
// size: Metadata/server-slicing/thumbnail-440x240.png.
const Folder = "Metadata/server-slicing/"

// PictureName is the entry of the picture of one size in a project.
func PictureName(width, height int) string {
	return fmt.Sprintf("%sthumbnail-%dx%d.png", Folder, width, height)
}

// sizePattern is one size of the thumbnails setting, upper-cased: 313X173,
// or 313X173/QOI since PrusaSlicer 2.6.
var sizePattern = regexp.MustCompile(`^(\d{1,4})X(\d{1,4})(?:/(PNG|JPG|QOI))?$`)

// Parse reads PrusaSlicer's thumbnails setting. A size with no format of its
// own takes thumbnails_format, which PrusaSlicer before 2.6 wrote, and PNG
// when that is empty. A size it cannot read, or one out of bounds, is left
// out. At most MaxSizes are answered.
func Parse(thumbnails, format string) []Size {
	fallback := PNG
	if found, ok := formatOf(strings.TrimSpace(format)); ok {
		fallback = found
	}

	var out []Size

	for item := range strings.SplitSeq(thumbnails, ",") {
		found := sizePattern.FindStringSubmatch(strings.ToUpper(strings.TrimSpace(item)))
		if found == nil {
			continue
		}

		width, _ := strconv.Atoi(found[1])
		height, _ := strconv.Atoi(found[2])

		if width < 1 || height < 1 || width > MaxSide || height > MaxSide {
			continue
		}

		size := Size{Width: width, Height: height, Format: fallback}
		if named, ok := formatOf(found[3]); ok {
			size.Format = named
		}

		out = append(out, size)
		if len(out) == MaxSizes {
			break
		}
	}

	return out
}

func formatOf(name string) (Format, bool) {
	switch strings.ToUpper(name) {
	case "PNG":
		return PNG, true
	case "JPG":
		return JPG, true
	case "QOI":
		return QOI, true
	}

	return "", false
}

// Picture is one picture, encoded, as it goes into the G-code.
type Picture struct {
	Size

	Data []byte
}

// ErrPicture reports a picture in a project that this package does not take.
var ErrPicture = errors.New("a picture of the project cannot be read")

// FromProject reads the pictures the page stored in a project, for each size
// asked for. A size the project carries no picture of is answered in
// missing. A picture that is not a PNG of the size its name says fails.
func FromProject(project *zip.Reader, sizes []Size) (pictures []Picture, missing []Size, err error) {
	for _, size := range sizes {
		entry, found := entryOf(project, PictureName(size.Width, size.Height))
		if !found {
			missing = append(missing, size)

			continue
		}

		picture, readErr := readPicture(entry, size)
		if readErr != nil {
			return nil, nil, readErr
		}

		pictures = append(pictures, picture)
	}

	return pictures, missing, nil
}

func entryOf(project *zip.Reader, name string) (*zip.File, bool) {
	for _, entry := range project.File {
		if entry.Name == name {
			return entry, true
		}
	}

	return nil, false
}

func readPicture(entry *zip.File, size Size) (Picture, error) {
	if entry.UncompressedSize64 > maxEntryBytes {
		return Picture{}, fmt.Errorf("%w: %s is over %d MiB", ErrPicture, entry.Name, maxPictureMB)
	}

	file, err := entry.Open()
	if err != nil {
		return Picture{}, fmt.Errorf("%w: %s: %w", ErrPicture, entry.Name, err)
	}

	defer func() { _ = file.Close() }() // read-only

	held, err := io.ReadAll(io.LimitReader(file, maxEntryBytes+1))
	if err != nil {
		return Picture{}, fmt.Errorf("%w: %s: %w", ErrPicture, entry.Name, err)
	}

	config, err := png.DecodeConfig(bytes.NewReader(held))
	if err != nil {
		return Picture{}, fmt.Errorf("%w: %s is not a PNG: %w", ErrPicture, entry.Name, err)
	}

	if config.Width != size.Width || config.Height != size.Height {
		return Picture{}, fmt.Errorf("%w: %s is %dx%d", ErrPicture, entry.Name, config.Width, config.Height)
	}

	picture := Picture{Size: size}

	if size.Format == PNG {
		picture.Data = held

		return picture, nil
	}

	decoded, err := png.Decode(bytes.NewReader(held))
	if err != nil {
		return Picture{}, fmt.Errorf("%w: %s: %w", ErrPicture, entry.Name, err)
	}

	picture.Data, err = Encode(decoded, size.Format)
	if err != nil {
		return Picture{}, fmt.Errorf("%w: %s: %w", ErrPicture, entry.Name, err)
	}

	return picture, nil
}

// jpegQuality is the quality a JPG picture is written at, PrusaSlicer's own.
const jpegQuality = 85

// Encode writes a picture in one format.
func Encode(picture image.Image, format Format) ([]byte, error) {
	var out bytes.Buffer

	var err error

	switch format {
	case PNG:
		err = png.Encode(&out, picture)
	case JPG:
		err = jpeg.Encode(&out, picture, &jpeg.Options{Quality: jpegQuality})
	case QOI:
		err = encodeQOI(&out, picture)
	default:
		err = fmt.Errorf("the format %q is not one a printer reads", format)
	}

	return out.Bytes(), err
}

// Setting reads the thumbnails and thumbnails_format settings from the text
// of a PrusaSlicer config: an INI export, or a project's Slic3r_PE.config,
// whose lines start with "; ".
func Setting(config io.Reader) (thumbnails, format string) {
	scanner := bufio.NewScanner(io.LimitReader(config, maxConfigBytes))
	scanner.Buffer(make([]byte, 0, configLineBytes), maxConfigLineBytes)

	for scanner.Scan() {
		line := strings.TrimPrefix(strings.TrimSpace(scanner.Text()), ";")

		key, value, found := strings.Cut(line, "=")
		if !found {
			continue
		}

		switch strings.TrimSpace(key) {
		case "thumbnails":
			thumbnails = strings.TrimSpace(value)
		case "thumbnails_format":
			format = strings.TrimSpace(value)
		}
	}

	return thumbnails, format
}

// ProjectConfig is the project's own settings file.
const ProjectConfig = "Metadata/Slic3r_PE.config"

// ProjectSetting reads the thumbnails setting a project's own settings name.
func ProjectSetting(project *zip.Reader) (thumbnails, format string) {
	entry, found := entryOf(project, ProjectConfig)
	if !found {
		return "", ""
	}

	file, err := entry.Open()
	if err != nil {
		return "", ""
	}

	defer func() { _ = file.Close() }() // read-only

	return Setting(file)
}
