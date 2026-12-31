package onnx

import (
	"fmt"
	"slices"
)

// constant is the tensor a node carries.
func constant(_ engine, n *node, _ []*Tensor) ([]*Tensor, error) {
	t := n.attributes["value"].tensor
	if t == nil {
		return nil, fmt.Errorf("%w: a constant without a tensor", ErrUnsupported)
	}

	return []*Tensor{t}, nil
}

// shape is the shape of the input, as numbers.
func shape(_ engine, _ *node, in []*Tensor) ([]*Tensor, error) {
	if len(in) != 1 {
		return nil, fmt.Errorf("%w: a shape of one tensor is wanted", ErrShape)
	}

	out := make([]int64, len(in[0].Shape))
	for i, d := range in[0].Shape {
		out[i] = int64(d)
	}

	return []*Tensor{newInts([]int{len(out)}, out)}, nil
}

// cast turns numbers into whole ones. The models only ever cast whole ones,
// which changes nothing.
func cast(_ engine, n *node, in []*Tensor) ([]*Tensor, error) {
	if len(in) != 1 || !in[0].isInts() || n.attributes["to"].number != typeInt64 {
		return nil, fmt.Errorf("%w: a cast to type %d", ErrUnsupported, n.attributes["to"].number)
	}

	return []*Tensor{in[0]}, nil
}

// withList is the list of whole numbers an operation takes as its second
// input.
func withList(n *node, in []*Tensor) ([]int, error) {
	if len(in) < pair {
		return nil, fmt.Errorf("%w: %s without its second input", ErrShape, n.op)
	}

	return in[1].asInts()
}

func reshape(_ engine, n *node, in []*Tensor) ([]*Tensor, error) {
	wanted, err := withList(n, in)
	if err != nil {
		return nil, err
	}

	open, known := -1, 1

	for i, d := range wanted {
		switch {
		case d == 0 && i < len(in[0].Shape):
			wanted[i] = in[0].Shape[i]
		case d == -1 && open < 0:
			open = i

			continue
		case d < 1:
			return nil, fmt.Errorf("%w: %v to %v", ErrShape, in[0].Shape, wanted)
		}

		known *= wanted[i]
	}

	if open >= 0 {
		wanted[open] = in[0].size() / max(known, 1)
	}

	out, err := in[0].reshaped(wanted)
	if err != nil {
		return nil, err
	}

	return []*Tensor{out}, nil
}

func squeeze(_ engine, n *node, in []*Tensor) ([]*Tensor, error) {
	axes, err := withList(n, in)
	if err != nil {
		return nil, err
	}

	left := slices.Clone(in[0].Shape)

	for _, a := range axes {
		at, wrong := axis(a, len(in[0].Shape))
		if wrong != nil {
			return nil, wrong
		}

		left[at] = 0
	}

	out, err := in[0].reshaped(slices.DeleteFunc(left, func(d int) bool { return d == 0 }))
	if err != nil {
		return nil, err
	}

	return []*Tensor{out}, nil
}

func unsqueeze(_ engine, n *node, in []*Tensor) ([]*Tensor, error) {
	axes, err := withList(n, in)
	if err != nil {
		return nil, err
	}

	rank := len(in[0].Shape) + len(axes)
	added := make([]bool, rank)

	for _, a := range axes {
		at, wrong := axis(a, rank)
		if wrong != nil {
			return nil, wrong
		}

		added[at] = true
	}

	wanted, old := make([]int, rank), in[0].Shape

	for i := range wanted {
		if wanted[i] = 1; added[i] {
			continue
		}

		if len(old) == 0 {
			return nil, fmt.Errorf("%w: a dimension is added twice", ErrShape)
		}

		wanted[i], old = old[0], old[1:]
	}

	out, err := in[0].reshaped(wanted)
	if err != nil {
		return nil, err
	}

	return []*Tensor{out}, nil
}

// transpose puts the dimensions into another order.
func (e engine) transpose(n *node, in []*Tensor) ([]*Tensor, error) {
	if err := wantFloats(in, 1); err != nil {
		return nil, err
	}

	x, order := in[0], n.attributes["perm"].list
	if len(order) != len(x.Shape) || len(order) == 0 {
		return nil, fmt.Errorf("%w: %v in the order %v", ErrShape, x.Shape, order)
	}

	own := strides(x.Shape)
	wanted, steps := make([]int, len(order)), make([]int, len(order))
	seen := make([]bool, len(order))

	for i, d := range order {
		if d < 0 || int(d) >= len(order) || seen[d] {
			return nil, fmt.Errorf("%w: %v in the order %v", ErrShape, x.Shape, order)
		}

		seen[d] = true
		wanted[i], steps[i] = x.Shape[d], own[d]
	}

	out := NewFloats(wanted...)
	last := len(wanted) - 1
	line, step := wanted[last], steps[last]

	if line == 0 {
		return []*Tensor{out}, nil
	}

	e.parallel(len(out.Floats)/line, func(lo, hi int) {
		for l := lo; l < hi; l++ {
			at := 0
			for d, rest := last-1, l; d >= 0; d-- {
				at += rest % wanted[d] * steps[d]
				rest /= wanted[d]
			}

			into := out.Floats[l*line:][:line]
			for i := range into {
				into[i] = x.Floats[at+i*step]
			}
		}
	})

	return []*Tensor{out}, nil
}

// concat puts tensors one after the other along a dimension.
func concat(_ engine, n *node, in []*Tensor) ([]*Tensor, error) {
	if len(in) == 0 {
		return nil, fmt.Errorf("%w: nothing to join", ErrShape)
	}

	at, err := axis(int(n.attributes["axis"].number), len(in[0].Shape))
	if err != nil {
		return nil, err
	}

	joined := slices.Clone(in[0].Shape)
	joined[at] = 0

	for _, t := range in {
		if len(t.Shape) != len(joined) || t.isInts() != in[0].isInts() {
			return nil, fmt.Errorf("%w: %v beside %v", ErrShape, t.Shape, in[0].Shape)
		}

		for i, d := range t.Shape {
			if i != at && d != joined[i] {
				return nil, fmt.Errorf("%w: %v beside %v", ErrShape, t.Shape, in[0].Shape)
			}
		}

		joined[at] += t.Shape[at]
	}

	out := &Tensor{Shape: joined}
	outer := count(joined[:at])

	for o := range outer {
		for _, t := range in {
			if run := t.size() / outer; t.isInts() {
				out.Ints = append(out.Ints, t.Ints[o*run:][:run]...)
			} else {
				out.Floats = append(out.Floats, t.Floats[o*run:][:run]...)
			}
		}
	}

	return []*Tensor{out}, nil
}

// The inputs of Slice after the tensor: where to start, where to stop, and
// over which dimensions.
const sliceInputs = 4

// slice takes a stretch out of a list of whole numbers, which is the only use
// the models have for it.
func slice(_ engine, n *node, in []*Tensor) ([]*Tensor, error) {
	if len(in) != sliceInputs || !in[0].isInts() || len(in[0].Shape) != 1 {
		return nil, fmt.Errorf("%w: %s of anything but a list", ErrUnsupported, n.op)
	}

	from, to, length := in[1].Ints, in[2].Ints, int64(in[0].size())
	if len(from) != 1 || len(to) != 1 {
		return nil, fmt.Errorf("%w: %s over more than one dimension", ErrUnsupported, n.op)
	}

	bound := func(v int64) int64 {
		if v < 0 {
			v += length
		}

		return min(max(v, 0), length)
	}

	lo := bound(from[0])
	hi := max(bound(to[0]), lo)

	return []*Tensor{newInts([]int{int(hi - lo)}, slices.Clone(in[0].Ints[lo:hi]))}, nil
}

// split cuts a tensor into parts along a dimension.
func split(_ engine, n *node, in []*Tensor) ([]*Tensor, error) {
	sizes, err := withList(n, in)
	if err != nil {
		return nil, err
	}

	if err = wantFloats(in, 1); err != nil {
		return nil, err
	}

	x := in[0]

	at, err := axis(int(n.attributes["axis"].number), len(x.Shape))
	if err != nil {
		return nil, err
	}

	outer, length, inner := around(x.Shape, at)
	out := make([]*Tensor, len(sizes))
	start := 0

	for i, size := range sizes {
		if size < 0 || start+size > length {
			return nil, fmt.Errorf("%w: %v in parts of %v", ErrShape, x.Shape, sizes)
		}

		part := slices.Clone(x.Shape)
		part[at] = size
		out[i] = NewFloats(part...)

		for o := range outer {
			copy(out[i].Floats[o*size*inner:][:size*inner], x.Floats[(o*length+start)*inner:])
		}

		start += size
	}

	return out, nil
}

// gather picks elements along a dimension by their number.
func gather(_ engine, n *node, in []*Tensor) ([]*Tensor, error) {
	if len(in) != 2 || !in[1].isInts() {
		return nil, fmt.Errorf("%w: %s wants a tensor and numbers", ErrShape, n.op)
	}

	x, picks := in[0], in[1]

	at, err := axis(int(n.attributes["axis"].number), len(x.Shape))
	if err != nil {
		return nil, err
	}

	outer, length, inner := around(x.Shape, at)
	out := &Tensor{Shape: slices.Concat(x.Shape[:at], picks.Shape, x.Shape[at+1:])}

	for o := range outer {
		for _, p := range picks.Ints {
			i, wrong := axis(int(p), length)
			if wrong != nil {
				return nil, wrong
			}

			if from := (o*length + i) * inner; x.isInts() {
				out.Ints = append(out.Ints, x.Ints[from:][:inner]...)
			} else {
				out.Floats = append(out.Floats, x.Floats[from:][:inner]...)
			}
		}
	}

	return []*Tensor{out}, nil
}
