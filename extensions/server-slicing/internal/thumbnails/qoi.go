package thumbnails

import (
	"bufio"
	"encoding/binary"
	"image"
	"image/color"
	"io"
	"math"
)

// QOI is the "Quite OK Image" format the Buddy firmware draws its pictures
// from (https://qoiformat.org/qoi-specification.pdf). The encoder writes
// every pixel with alpha, as PrusaSlicer does.
const (
	qoiOpIndex = 0x00
	qoiOpDiff  = 0x40
	qoiOpLuma  = 0x80
	qoiOpRun   = 0xc0
	qoiOpRGB   = 0xfe
	qoiOpRGBA  = 0xff
	qoiMaxRun  = 62
	qoiChannel = 4
	// qoiHeader is the bytes before the first pixel, and qoiIndex the colours
	// the format remembers.
	qoiHeader = 14
	qoiIndex  = 64
	qoiOpaque = 255
	// lumaGreen and lumaRest are the biases of a luma op: green takes 6 bits,
	// red and blue 4 each, as differences from green.
	lumaGreen = 32
	lumaRest  = 8
	// diffBias is the bias of a diff op, whose differences are -2 to 1.
	diffBias = 2
)

// low is the lowest byte of an op the encoder built from parts it bounded.
func low(op int) byte { return byte(op & math.MaxUint8) }

// qoiEnd closes a QOI stream: seven zero bytes and a one.
var qoiEnd = [8]byte{0, 0, 0, 0, 0, 0, 0, 1}

type qoiPixel struct{ r, g, b, a uint8 }

// hash is the place of a colour in the index, as the specification sets it.
func (p qoiPixel) hash() int {
	return (int(p.r)*3 + int(p.g)*5 + int(p.b)*7 + int(p.a)*11) % qoiIndex
}

func encodeQOI(into io.Writer, picture image.Image) error {
	bounds := picture.Bounds()
	out := bufio.NewWriter(into)

	header := make([]byte, qoiHeader)
	copy(header, "qoif")
	binary.BigEndian.PutUint32(header[4:], uint32(bounds.Dx())) //nolint:gosec // a side is at most MaxSide
	binary.BigEndian.PutUint32(header[8:], uint32(bounds.Dy())) //nolint:gosec // a side is at most MaxSide
	header[12] = qoiChannel
	header[13] = 0 // sRGB with linear alpha

	if _, err := out.Write(header); err != nil {
		return err
	}

	var seen [qoiIndex]qoiPixel

	previous := qoiPixel{a: qoiOpaque}
	run := 0

	flushRun := func() {
		if run > 0 {
			_ = out.WriteByte(low(qoiOpRun | (run - 1))) // the error is the writer's, read at Flush
			run = 0
		}
	}

	for y := bounds.Min.Y; y < bounds.Max.Y; y++ {
		for x := bounds.Min.X; x < bounds.Max.X; x++ {
			found, _ := color.NRGBAModel.Convert(picture.At(x, y)).(color.NRGBA) // the model's own type
			pixel := qoiPixel{found.R, found.G, found.B, found.A}

			if pixel == previous {
				run++
				if run == qoiMaxRun {
					flushRun()
				}

				continue
			}

			flushRun()

			at := pixel.hash()
			if seen[at] == pixel {
				_ = out.WriteByte(low(qoiOpIndex | at))
				previous = pixel

				continue
			}

			seen[at] = pixel
			writePixel(out, pixel, previous)
			previous = pixel
		}
	}

	flushRun()

	if _, err := out.Write(qoiEnd[:]); err != nil {
		return err
	}

	return out.Flush()
}

// writePixel writes one pixel that is neither the last one nor in the index,
// as a difference from the last one where it is small enough.
func writePixel(out *bufio.Writer, pixel, previous qoiPixel) {
	if pixel.a != previous.a {
		_, _ = out.Write([]byte{qoiOpRGBA, pixel.r, pixel.g, pixel.b, pixel.a})

		return
	}

	// The differences wrap, as the format's arithmetic is modulo 256.
	dr := int8(pixel.r - previous.r) //nolint:gosec // wrapping is the point
	dg := int8(pixel.g - previous.g) //nolint:gosec // wrapping is the point
	db := int8(pixel.b - previous.b) //nolint:gosec // wrapping is the point

	if dr >= -diffBias && dr < diffBias && dg >= -diffBias && dg < diffBias && db >= -diffBias && db < diffBias {
		_ = out.WriteByte(low(qoiOpDiff | int(dr+diffBias)<<4 | int(dg+diffBias)<<2 | int(db+diffBias)))

		return
	}

	drg, dbg := dr-dg, db-dg
	if dg >= -lumaGreen && dg < lumaGreen && drg >= -lumaRest && drg < lumaRest && dbg >= -lumaRest && dbg < lumaRest {
		_, _ = out.Write([]byte{low(qoiOpLuma | int(dg+lumaGreen)), low(int(drg+lumaRest)<<4 | int(dbg+lumaRest))})

		return
	}

	_, _ = out.Write([]byte{qoiOpRGB, pixel.r, pixel.g, pixel.b})
}
