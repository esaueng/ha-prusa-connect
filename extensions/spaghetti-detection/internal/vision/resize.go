package vision

import (
	"image"
	"image/draw"
	"math"
)

// channels is red, green and blue.
const channels = 3

// raster is a picture as rows of red, green and blue bytes.
type raster struct {
	width, height int
	pixels        []uint8
}

// rasterOf reads any picture into a raster. Transparency is dropped.
func rasterOf(img image.Image) raster {
	b := img.Bounds()

	rgba, ok := img.(*image.RGBA)
	if !ok {
		rgba = image.NewRGBA(image.Rect(0, 0, b.Dx(), b.Dy()))
		draw.Draw(rgba, rgba.Bounds(), img, b.Min, draw.Src)
		b = rgba.Bounds()
	}

	r := raster{width: b.Dx(), height: b.Dy(), pixels: make([]uint8, 0, b.Dx()*b.Dy()*channels)}

	for y := b.Min.Y; y < b.Max.Y; y++ {
		const step = 4 // red, green, blue, alpha

		line := rgba.Pix[rgba.PixOffset(b.Min.X, y):][:b.Dx()*step]
		for x := 0; x < len(line); x += step {
			r.pixels = append(r.pixels, line[x], line[x+1], line[x+2])
		}
	}

	return r
}

// crop is the part of r from (left, top).
func (r raster) crop(left, top, width, height int) raster {
	out := raster{width: width, height: height, pixels: make([]uint8, 0, width*height*channels)}

	for y := top; y < top+height; y++ {
		out.pixels = append(out.pixels, r.pixels[(y*r.width+left)*channels:][:width*channels]...)
	}

	return out
}

// weights is how much of each pixel, from start on, goes into one pixel of
// the result.
type weights struct {
	start int
	share []int32
}

// The shares are whole numbers with this many bits behind the point, so that
// a picture gets the same bytes on every processor.
const (
	shareBits = 22
	shareOne  = 1 << shareBits
	shareHalf = 1 << (shareBits - 1)
)

// triangle is how a picture of from pixels becomes one of to pixels: each new
// pixel averages the old ones around it, weighted by how near they are. When
// the picture shrinks, the reach grows with it, so that no pixel is skipped.
// The models were trained on pictures made smaller this way.
func triangle(from, to int) []weights {
	const middle = 0.5 // of a pixel

	scale := float64(from) / float64(to)
	reach := max(scale, 1)
	out := make([]weights, to)

	for i := range out {
		centre := (float64(i) + middle) * scale
		first := max(int(centre-reach+middle), 0)
		last := min(int(centre+reach+middle), from)
		shares := make([]float64, last-first)
		sum := 0.0

		for k := range shares {
			shares[k] = max(0, 1-math.Abs((float64(first+k)-centre+middle)/reach))
			sum += shares[k]
		}

		out[i] = weights{start: first, share: make([]int32, len(shares))}
		for k, s := range shares {
			out[i].share[k] = int32(math.Round(s / sum * shareOne))
		}
	}

	return out
}

// resize makes r width by height, first along the rows and then along the
// columns, rounding to whole bytes after each.
func (r raster) resize(width, height int) raster {
	if width != r.width {
		out := raster{width: width, height: r.height, pixels: make([]uint8, width*r.height*channels)}
		across := triangle(r.width, width)

		for y := range r.height {
			from, into := r.pixels[y*r.width*channels:], out.pixels[y*width*channels:]
			for x, w := range across {
				blend(into[x*channels:], from[w.start*channels:], w.share, channels)
			}
		}

		r = out
	}

	if height != r.height {
		out := raster{width: width, height: height, pixels: make([]uint8, width*height*channels)}
		line := width * channels

		for y, w := range triangle(r.height, height) {
			for x := range width {
				blend(out.pixels[y*line+x*channels:], r.pixels[w.start*line+x*channels:], w.share, line)
			}
		}

		r = out
	}

	return r
}

// blend writes one pixel: the weighted sum of the pixels of from that lie
// step bytes apart.
func blend(into, from []uint8, share []int32, step int) {
	red, green, blue := int64(shareHalf), int64(shareHalf), int64(shareHalf)

	for k, s := range share {
		pixel := from[k*step:][:channels]
		red += int64(pixel[0]) * int64(s)
		green += int64(pixel[1]) * int64(s)
		blue += int64(pixel[2]) * int64(s)
	}

	into[0], into[1], into[2] = clamp(red>>shareBits), clamp(green>>shareBits), clamp(blue>>shareBits)
}

func clamp(v int64) uint8 { return uint8(min(max(v, 0), math.MaxUint8)) }
