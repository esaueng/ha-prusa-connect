package vision

import (
	"bytes"
	"errors"
	"fmt"
	"image"
	"image/jpeg"
	_ "image/png" // a camera may keep its pictures as PNG
	"math"
)

// ErrFormat is a file that is no picture this package can read.
var ErrFormat = errors.New("the file is not a readable picture")

// maxPixels bounds a picture before it is unpacked: a small file can hold a
// picture that fills the memory.
const maxPixels = 40_000_000

// Decode reads a JPEG or a PNG.
func Decode(data []byte) (image.Image, error) {
	size, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil {
		return nil, fmt.Errorf("%w: %w", ErrFormat, err)
	}

	if size.Width < 1 || size.Height < 1 || size.Width > maxPixels/size.Height {
		return nil, fmt.Errorf("%w: %d by %d", ErrFormat, size.Width, size.Height)
	}

	img, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, fmt.Errorf("%w: %w", ErrFormat, err)
	}

	return img, nil
}

// The picture a person is shown. It is small enough for a page and large
// enough to see loose filament on it.
const (
	shownSide    = 1280
	shownQuality = 80
)

// Shown is a picture as a JPEG for a page, made smaller when it is large.
func Shown(img image.Image) ([]byte, error) {
	r := rasterOf(img)

	if longer := max(r.width, r.height); longer > shownSide {
		scale := float64(shownSide) / float64(longer)
		r = r.resize(scaled(r.width, scale), scaled(r.height, scale))
	}

	out := image.NewRGBA(image.Rect(0, 0, r.width, r.height))
	for i := range r.width * r.height {
		pixel := out.Pix[i*4 : i*4+4 : i*4+4]
		copy(pixel, r.pixels[i*channels:][:channels])
		pixel[channels] = math.MaxUint8
	}

	var data bytes.Buffer
	if err := jpeg.Encode(&data, out, &jpeg.Options{Quality: shownQuality}); err != nil {
		return nil, fmt.Errorf("draw the picture: %w", err)
	}

	return data.Bytes(), nil
}

func scaled(side int, by float64) int { return max(int(math.Round(float64(side)*by)), 1) }
