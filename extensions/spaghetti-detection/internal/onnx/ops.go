package onnx

import (
	"errors"
	"fmt"
	"math"
	"slices"
)

// ErrUnsupported is an operation, or a form of one, this package has no code
// for.
var ErrUnsupported = errors.New("the model uses an operation this server cannot run")

// operation computes the outputs of a node from its inputs, none of them nil.
type operation func(e engine, n *node, in []*Tensor) ([]*Tensor, error)

// operations are the ones this package can run, by their ONNX name.
var operations = map[string]operation{
	"Add": arithmetic(
		func(a, b float32) float32 { return a + b },
		func(a, b int64) int64 { return a + b },
	),
	"Sub": arithmetic(
		func(a, b float32) float32 { return a - b },
		func(a, b int64) int64 { return a - b },
	),
	"Mul": arithmetic(
		func(a, b float32) float32 { return a * b },
		func(a, b int64) int64 { return a * b },
	),
	"Div":                arithmetic(func(a, b float32) float32 { return a / b }, divide),
	"Mod":                arithmetic(nil, modulo),
	"Relu":               elementwise(func(v float32) float32 { return max(v, 0) }),
	"Erf":                elementwise(erf),
	"Sigmoid":            elementwise(func(v float32) float32 { return float32(1 / (1 + math.Exp(-float64(v)))) }),
	"Conv":               engine.conv,
	"MatMul":             engine.product,
	"Softmax":            engine.softmax,
	"LayerNormalization": engine.layerNorm,
	"LpNormalization":    engine.lpNorm,
	"ReduceMean":         reduce(mean),
	"ReduceLogSumExp":    reduce(logSumExp),
	"Constant":           constant,
	"Shape":              shape,
	"Cast":               cast,
	"Reshape":            reshape,
	"Squeeze":            squeeze,
	"Unsqueeze":          unsqueeze,
	"Transpose":          engine.transpose,
	"Concat":             concat,
	"Slice":              slice,
	"Split":              split,
	"Gather":             gather,
}

// divide is the quotient of two whole numbers. The models divide sizes, and
// never by zero; a zero answers zero rather than ending the process.
func divide(a, b int64) int64 {
	if b == 0 {
		return 0
	}

	return a / b
}

// modulo is the remainder with the sign of the divisor, which is what ONNX
// asks for.
func modulo(a, b int64) int64 {
	if b == 0 {
		return 0
	}

	r := a % b
	if r != 0 && (r < 0) != (b < 0) {
		r += b
	}

	return r
}

// elementwise runs f over every number.
func elementwise(f func(v float32) float32) operation {
	return func(e engine, _ *node, in []*Tensor) ([]*Tensor, error) {
		if err := wantFloats(in, 1); err != nil {
			return nil, err
		}

		out := NewFloats(in[0].Shape...)
		e.each(len(out.Floats), func(lo, hi int) {
			from := in[0].Floats[lo:hi]
			for i, v := range from {
				out.Floats[lo+i] = f(v)
			}
		})

		return []*Tensor{out}, nil
	}
}

// wantFloats refuses inputs that are missing or hold whole numbers.
func wantFloats(in []*Tensor, n int) error {
	if len(in) < n {
		return fmt.Errorf("%w: %d inputs of %d", ErrShape, len(in), n)
	}

	for _, t := range in[:n] {
		if t.isInts() {
			return fmt.Errorf("%w: an input holds no fractions", ErrShape)
		}
	}

	return nil
}

// arithmetic runs an operation of two numbers over two tensors, repeating the
// smaller one along each dimension it has only one of.
func arithmetic(floats func(a, b float32) float32, ints func(a, b int64) int64) operation {
	return func(e engine, _ *node, in []*Tensor) ([]*Tensor, error) {
		if len(in) != 2 || in[0].isInts() != in[1].isInts() {
			return nil, fmt.Errorf("%w: two inputs of one kind are wanted", ErrShape)
		}

		joined, err := broadcast(in[0].Shape, in[1].Shape)
		if err != nil {
			return nil, err
		}

		a, b := repeats(in[0].Shape, joined), repeats(in[1].Shape, joined)

		if in[0].isInts() {
			out := newInts(joined, make([]int64, count(joined)))
			pairwise(engine{workers: 1}, joined, a, b, in[0].Ints, in[1].Ints, out.Ints, ints)

			return []*Tensor{out}, nil
		}

		if floats == nil {
			return nil, fmt.Errorf("%w: a remainder of fractions", ErrUnsupported)
		}

		out := NewFloats(joined...)
		pairwise(e, joined, a, b, in[0].Floats, in[1].Floats, out.Floats, floats)

		return []*Tensor{out}, nil
	}
}

// broadcast is the shape two shapes have in common, each stretched where it
// has one element.
func broadcast(a, b []int) ([]int, error) {
	out := make([]int, max(len(a), len(b)))

	for i := range out {
		x, y := 1, 1
		if j := i - len(out) + len(a); j >= 0 {
			x = a[j]
		}

		if j := i - len(out) + len(b); j >= 0 {
			y = b[j]
		}

		if x != y && x != 1 && y != 1 {
			return nil, fmt.Errorf("%w: %v with %v", ErrShape, a, b)
		}

		out[i] = max(x, y)
	}

	return out, nil
}

// repeats is the strides of shape inside joined: zero along a dimension the
// shape repeats.
func repeats(shape, joined []int) []int {
	out := make([]int, len(joined))
	own := strides(shape)

	for i, d := range shape {
		if d != 1 {
			out[len(joined)-len(shape)+i] = own[i]
		}
	}

	return out
}

// alongLine computes f over two lines of numbers. A step is 0 on a side that
// repeats one number.
func alongLine[T float32 | int64](out, a, b []T, stepA, stepB int, f func(a, b T) T) {
	switch {
	case stepA == 1 && stepB == 1:
		a, b = a[:len(out)], b[:len(out)]
		for i := range out {
			out[i] = f(a[i], b[i])
		}
	case stepA == 1 && stepB == 0:
		a = a[:len(out)]
		for i := range out {
			out[i] = f(a[i], b[0])
		}
	default:
		for i := range out {
			out[i] = f(a[i*stepA], b[i*stepB])
		}
	}
}

// pairwise computes f over two tensors laid out with the strides sa and sb.
func pairwise[T float32 | int64](e engine, dims, sa, sb []int, a, b, out []T, f func(a, b T) T) {
	line, stepA, stepB := 1, 0, 0
	if last := len(dims) - 1; last >= 0 {
		line, stepA, stepB = dims[last], sa[last], sb[last]
		dims, sa, sb = dims[:last], sa[:last], sb[:last]
	}

	// Dimensions both sides run through without a gap are one long line.
	for last := len(dims) - 1; last >= 0 && sa[last] == stepA*line && sb[last] == stepB*line; last-- {
		line *= dims[last]
		dims, sa, sb = dims[:last], sa[:last], sb[:last]
	}

	lines := count(dims)
	run := func(l, lo, hi int) {
		atA, atB := 0, 0
		for d, rest := len(dims)-1, l; d >= 0; d-- {
			atA += rest % dims[d] * sa[d]
			atB += rest % dims[d] * sb[d]
			rest /= dims[d]
		}

		alongLine(out[l*line:][lo:hi], a[atA+lo*stepA:], b[atB+lo*stepB:], stepA, stepB, f)
	}

	if lines == 1 {
		e.each(line, func(lo, hi int) { run(0, lo, hi) })

		return
	}

	if lines*line < 2*grain {
		e.workers = 1
	}

	e.parallel(lines, func(lo, hi int) {
		for l := lo; l < hi; l++ {
			run(l, 0, line)
		}
	})
}

// product is the ONNX operation MatMul: the matrix product of the last two
// dimensions, for each of the ones before them.
func (e engine) product(_ *node, in []*Tensor) ([]*Tensor, error) {
	if err := wantFloats(in, pair); err != nil {
		return nil, err
	}

	a, b := in[0], in[1]
	if len(a.Shape) < 2 || len(b.Shape) < 2 {
		return nil, fmt.Errorf("%w: a product of %v and %v", ErrShape, a.Shape, b.Shape)
	}

	batchA, rows, depth := matrix(a.Shape)
	batchB, depthB, columns := matrix(b.Shape)

	if depth != depthB {
		return nil, fmt.Errorf("%w: a product of %v and %v", ErrShape, a.Shape, b.Shape)
	}

	out := NewFloats(append(slices.Clone(batchA), rows, columns)...)

	switch {
	case count(batchB) == 1 && len(batchB) <= len(batchA):
		// One right matrix for every left one is one long product.
		e.matmul(count(batchA)*rows, depth, columns, a.Floats, b.Floats, out.Floats)
	case slices.Equal(batchA, batchB):
		one := engine{workers: 1}
		e.parallel(count(batchA), func(lo, hi int) {
			for i := lo; i < hi; i++ {
				one.matmul(rows, depth, columns, a.Floats[i*rows*depth:][:rows*depth],
					b.Floats[i*depth*columns:][:depth*columns], out.Floats[i*rows*columns:][:rows*columns])
			}
		})
	default:
		return nil, fmt.Errorf("%w: a product of %v and %v", ErrUnsupported, a.Shape, b.Shape)
	}

	return []*Tensor{out}, nil
}

// matrix splits a shape into the dimensions before the last two, and those.
func matrix(shape []int) (batch []int, rows, columns int) {
	n := len(shape)

	return shape[:n-2], shape[n-2], shape[n-1]
}

// lastLines runs work over each run of the last dimension of t.
func (e engine) lastLines(t *Tensor, work func(from, into []float32)) *Tensor {
	out := NewFloats(t.Shape...)
	line := t.Shape[len(t.Shape)-1]

	e.parallel(t.size()/line, func(lo, hi int) {
		for i := lo; i < hi; i++ {
			work(t.Floats[i*line:][:line], out.Floats[i*line:][:line])
		}
	})

	return out
}

// lastAxis refuses an operation over any dimension but the last.
func lastAxis(n *node, t *Tensor) error {
	at := -1
	if a, ok := n.attributes["axis"]; ok {
		at = int(a.number)
	}

	if last, err := axis(at, len(t.Shape)); err != nil || last != len(t.Shape)-1 || t.size() == 0 {
		return fmt.Errorf("%w: %s over dimension %d of %v", ErrUnsupported, n.op, at, t.Shape)
	}

	return nil
}

func (e engine) softmax(n *node, in []*Tensor) ([]*Tensor, error) {
	if err := wantFloats(in, 1); err != nil {
		return nil, err
	}

	if err := lastAxis(n, in[0]); err != nil {
		return nil, err
	}

	return []*Tensor{e.lastLines(in[0], func(from, into []float32) {
		top := slices.Max(from)
		sum := 0.0

		for i, v := range from {
			p := math.Exp(float64(v - top))
			into[i] = float32(p)
			sum += p
		}

		scale := float32(1 / sum)
		for i := range into {
			into[i] *= scale
		}
	})}, nil
}

func (e engine) layerNorm(n *node, in []*Tensor) ([]*Tensor, error) {
	if err := wantFloats(in, pair); err != nil {
		return nil, err
	}

	if err := lastAxis(n, in[0]); err != nil {
		return nil, err
	}

	x, scale := in[0], in[1].Floats
	line := x.Shape[len(x.Shape)-1]
	offset := make([]float32, line)

	if len(in) > pair {
		offset = in[2].Floats
	}

	if len(scale) != line || len(offset) != line {
		return nil, fmt.Errorf("%w: a norm of %v over %v", ErrShape, in[1].Shape, x.Shape)
	}

	epsilon := 1e-5
	if a, ok := n.attributes["epsilon"]; ok {
		epsilon = float64(a.float)
	}

	return []*Tensor{e.lastLines(x, func(from, into []float32) {
		average := 0.0
		for _, v := range from {
			average += float64(v)
		}

		average /= float64(line)
		spread := 0.0

		for _, v := range from {
			spread += (float64(v) - average) * (float64(v) - average)
		}

		inverse := 1 / math.Sqrt(spread/float64(line)+epsilon)
		for i, v := range from {
			into[i] = float32((float64(v)-average)*inverse)*scale[i] + offset[i]
		}
	})}, nil
}

// lpNorm divides every line of the last dimension by its length.
func (e engine) lpNorm(n *node, in []*Tensor) ([]*Tensor, error) {
	if err := wantFloats(in, 1); err != nil {
		return nil, err
	}

	if err := lastAxis(n, in[0]); err != nil {
		return nil, err
	}

	if a, ok := n.attributes["p"]; ok && a.number != 2 {
		return nil, fmt.Errorf("%w: a norm of order %d", ErrUnsupported, a.number)
	}

	return []*Tensor{e.lastLines(in[0], func(from, into []float32) {
		sum := 0.0
		for _, v := range from {
			sum += float64(v) * float64(v)
		}

		if sum == 0 {
			return
		}

		inverse := float32(1 / math.Sqrt(sum))
		for i, v := range from {
			into[i] = v * inverse
		}
	})}, nil
}

func mean(values []float32) float32 {
	sum := 0.0
	for _, v := range values {
		sum += float64(v)
	}

	return float32(sum / float64(len(values)))
}

func logSumExp(values []float32) float32 {
	top := slices.Max(values)
	sum := 0.0

	for _, v := range values {
		sum += math.Exp(float64(v - top))
	}

	return top + float32(math.Log(sum))
}

// reduce turns every line along one dimension into one number.
func reduce(f func(values []float32) float32) operation {
	return func(_ engine, n *node, in []*Tensor) ([]*Tensor, error) {
		at, err := reducedAxis(n, in)
		if err != nil {
			return nil, err
		}

		x := in[0]
		_, length, inner := around(x.Shape, at)

		if length == 0 {
			return nil, fmt.Errorf("%w: %s over nothing", ErrShape, n.op)
		}

		left := slices.Clone(x.Shape)
		left[at] = 1

		if a, ok := n.attributes["keepdims"]; ok && a.number == 0 {
			left = slices.Delete(left, at, at+1)
		}

		out := NewFloats(left...)
		line := make([]float32, length)

		for i := range out.Floats {
			from := i/inner*length*inner + i%inner
			for k := range line {
				line[k] = x.Floats[from+k*inner]
			}

			out.Floats[i] = f(line)
		}

		return []*Tensor{out}, nil
	}
}

// reducedAxis is the one dimension an operation reduces.
func reducedAxis(n *node, in []*Tensor) (int, error) {
	if len(in) < pair || in[0].isInts() {
		return 0, fmt.Errorf("%w: %s wants numbers and a dimension", ErrShape, n.op)
	}

	axes, err := in[1].asInts()
	if err != nil {
		return 0, err
	}

	if len(axes) != 1 {
		return 0, fmt.Errorf("%w: %s over %d dimensions", ErrUnsupported, n.op, len(axes))
	}

	return axis(axes[0], len(in[0].Shape))
}

// around is how many numbers a shape has before a dimension, along it, and
// after it.
func around(shape []int, at int) (outer, length, inner int) {
	return count(shape[:at]), shape[at], count(shape[at+1:])
}
