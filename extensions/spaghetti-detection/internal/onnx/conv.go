package onnx

import "fmt"

// window is how a convolution walks over a picture.
type window struct {
	kernelH, kernelW int
	strideH, strideW int
	top, left        int
	bottom, right    int
}

const (
	pictureDims = 4 // batch, channels, height, width
	padSides    = 4 // top, left, bottom, right
)

// conv is the ONNX operation Conv over pictures, without dilation.
func (e engine) conv(n *node, in []*Tensor) ([]*Tensor, error) {
	if len(in) < 2 || len(in[0].Shape) != pictureDims || len(in[1].Shape) != pictureDims || in[0].Shape[0] != 1 {
		return nil, fmt.Errorf("%w: a convolution of one picture is wanted", ErrShape)
	}

	x, weight := in[0], in[1]
	channels, height, width := x.Shape[1], x.Shape[2], x.Shape[3]
	filters := weight.Shape[0]

	groups := 1
	if a, ok := n.attributes["group"]; ok {
		groups = int(a.number)
	}

	w, err := windowOf(n, weight)
	if err != nil {
		return nil, err
	}

	if groups < 1 || channels%groups != 0 || filters%groups != 0 || weight.Shape[1]*groups != channels {
		return nil, fmt.Errorf("%w: %d channels in %d groups through %v", ErrShape, channels, groups, weight.Shape)
	}

	outH := (height+w.top+w.bottom-w.kernelH)/w.strideH + 1
	outW := (width+w.left+w.right-w.kernelW)/w.strideW + 1

	if outH < 1 || outW < 1 {
		return nil, fmt.Errorf("%w: a picture of %dx%d is smaller than the kernel", ErrShape, height, width)
	}

	out := NewFloats(1, filters, outH, outW)

	switch {
	case groups == channels && filters == channels:
		e.depthwise(w, x, weight, out)
	case groups == 1:
		e.convolve(w, x, weight, out)
	default:
		return nil, fmt.Errorf("%w: a convolution of %d channels in %d groups", ErrUnsupported, channels, groups)
	}

	if len(in) > pair {
		if in[2].size() != filters {
			return nil, fmt.Errorf("%w: %d offsets for %d filters", ErrShape, in[2].size(), filters)
		}

		plane := outH * outW
		e.parallel(filters, func(lo, hi int) {
			for c := lo; c < hi; c++ {
				bias := in[2].Floats[c]
				for i, line := 0, out.Floats[c*plane:][:plane]; i < len(line); i++ {
					line[i] += bias
				}
			}
		})
	}

	return []*Tensor{out}, nil
}

// windowOf reads the settings of a convolution.
func windowOf(n *node, weight *Tensor) (window, error) {
	w := window{kernelH: weight.Shape[2], kernelW: weight.Shape[3], strideH: 1, strideW: 1}

	if s := n.attributes["strides"].list; len(s) == pair {
		w.strideH, w.strideW = int(s[0]), int(s[1])
	}

	if p := n.attributes["pads"].list; len(p) == padSides {
		w.top, w.left, w.bottom, w.right = int(p[0]), int(p[1]), int(p[2]), int(p[3])
	}

	for _, d := range n.attributes["dilations"].list {
		if d != 1 {
			return window{}, fmt.Errorf("%w: a dilated convolution", ErrUnsupported)
		}
	}

	if a, ok := n.attributes["auto_pad"]; ok && a.number != 0 {
		return window{}, fmt.Errorf("%w: a convolution that pads by itself", ErrUnsupported)
	}

	if w.strideH < 1 || w.strideW < 1 || min(w.top, w.left, w.bottom, w.right) < 0 {
		return window{}, fmt.Errorf("%w: strides and padding of a convolution", ErrShape)
	}

	return w, nil
}

// convolve lays every patch of the picture out as a column, and multiplies the
// filters with those. A 1x1 kernel needs no laying out: its patches are the
// picture.
func (e engine) convolve(w window, x, weight, out *Tensor) {
	channels, height, width := x.Shape[1], x.Shape[2], x.Shape[3]
	filters, outH, outW := out.Shape[1], out.Shape[2], out.Shape[3]
	patches := x.Floats
	depth := channels * w.kernelH * w.kernelW

	if w.kernelH != 1 || w.kernelW != 1 || outH != height || outW != width {
		patches = make([]float32, depth*outH*outW)

		e.parallel(depth, func(lo, hi int) {
			for d := lo; d < hi; d++ {
				c, ky, kx := d/(w.kernelH*w.kernelW), d/w.kernelW%w.kernelH, d%w.kernelW
				plane := x.Floats[c*height*width:][:height*width]
				w.gather(plane, patches[d*outH*outW:][:outH*outW], height, width, outW, ky, kx)
			}
		})
	}

	e.matmul(filters, depth, outH*outW, weight.Floats, patches, out.Floats)
}

// gather copies the number each patch has at (ky, kx) of the kernel. A patch
// that reaches past the picture finds zero there.
func (w window) gather(plane, into []float32, height, width, outW, ky, kx int) {
	for i := range into {
		y := i/outW*w.strideH + ky - w.top
		x := i%outW*w.strideW + kx - w.left

		if y >= 0 && y < height && x >= 0 && x < width {
			into[i] = plane[y*width+x]
		}
	}
}

// depthwise filters every channel with a kernel of its own.
func (e engine) depthwise(w window, x, weight, out *Tensor) {
	channels, height, width := x.Shape[1], x.Shape[2], x.Shape[3]
	outH, outW := out.Shape[2], out.Shape[3]
	padH, padW := height+w.top+w.bottom, width+w.left+w.right

	e.parallel(channels, func(lo, hi int) {
		// The channel with its border of zeros around it, so that the loops
		// below need no question about the edge.
		padded := make([]float32, padH*padW)

		for c := lo; c < hi; c++ {
			for y := range height {
				copy(padded[(y+w.top)*padW+w.left:][:width], x.Floats[(c*height+y)*width:][:width])
			}

			kernel := weight.Floats[c*w.kernelH*w.kernelW:][:w.kernelH*w.kernelW]

			for y := range outH {
				line := out.Floats[(c*outH+y)*outW:][:outW]

				for k, f := range kernel {
					addScaled(line, padded[(y*w.strideH+k/w.kernelW)*padW+k%w.kernelW:], w.strideW, f)
				}
			}
		}
	})
}

// addScaled adds every stride-th number of from, times f, to line.
func addScaled(line, from []float32, stride int, f float32) {
	if stride == 1 {
		from = from[:len(line)]
		for i := range line {
			line[i] += from[i] * f
		}

		return
	}

	for i := range line {
		line[i] += from[i*stride] * f
	}
}
