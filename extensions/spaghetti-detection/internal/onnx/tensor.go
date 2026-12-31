package onnx

import (
	"errors"
	"fmt"
	"slices"
)

// ErrShape is a tensor whose shape does not fit the operation it is given to.
var ErrShape = errors.New("the shapes do not fit")

// pair is two: the numbers of an operation on two tensors, and the sides of a
// picture.
const pair = 2

// Tensor is a block of numbers with a shape, the last dimension running
// fastest. It holds either float32 or int64 numbers, never both: a model
// computes its scores in the first and its shapes in the second.
type Tensor struct {
	Shape  []int
	Floats []float32
	Ints   []int64
}

// NewFloats is a tensor of float32 numbers, all zero.
func NewFloats(shape ...int) *Tensor {
	return &Tensor{Shape: slices.Clone(shape), Floats: make([]float32, count(shape))}
}

// newInts is a tensor holding values, which it keeps.
func newInts(shape []int, values []int64) *Tensor {
	return &Tensor{Shape: slices.Clone(shape), Ints: values}
}

// isInts answers whether t holds int64 numbers.
func (t *Tensor) isInts() bool { return t.Ints != nil }

// size is how many numbers t holds.
func (t *Tensor) size() int { return count(t.Shape) }

// reshaped is the same numbers under another shape of the same size.
func (t *Tensor) reshaped(shape []int) (*Tensor, error) {
	if count(shape) != t.size() {
		return nil, fmt.Errorf("%w: %v cannot take the numbers of %v", ErrShape, shape, t.Shape)
	}

	return &Tensor{Shape: slices.Clone(shape), Floats: t.Floats, Ints: t.Ints}, nil
}

// asInts reads t as a list of int64 numbers, which is how an operation takes
// its axes and shapes.
func (t *Tensor) asInts() ([]int, error) {
	if !t.isInts() {
		return nil, fmt.Errorf("%w: a list of whole numbers is wanted", ErrShape)
	}

	out := make([]int, len(t.Ints))
	for i, v := range t.Ints {
		out[i] = int(v)
	}

	return out, nil
}

// count multiplies the dimensions of a shape. No dimension means one number.
func count(shape []int) int {
	n := 1
	for _, d := range shape {
		n *= d
	}

	return n
}

// strides is how far apart two neighbours are in each dimension of shape.
func strides(shape []int) []int {
	out := make([]int, len(shape))
	step := 1

	for i := len(shape) - 1; i >= 0; i-- {
		out[i] = step
		step *= shape[i]
	}

	return out
}

// axis turns an axis that may count from the end into one that does not.
func axis(a, rank int) (int, error) {
	if a < 0 {
		a += rank
	}

	if a < 0 || a >= rank {
		return 0, fmt.Errorf("%w: axis %d of %d dimensions", ErrShape, a, rank)
	}

	return a, nil
}
