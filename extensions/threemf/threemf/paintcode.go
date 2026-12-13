package threemf

import (
	"errors"
	"slices"
	"strings"
)

// The support and seam painting of PrusaSlicer 2.9 is stored per triangle,
// as the subdivision TriangleSelector made of it. TriangleSelector::serialize
// writes one nibble for each triangle of the subdivision, depth first. The two
// low bits of a nibble are how many sides of the triangle are split, 0 to 3.
// A split nibble has the side that is split, or kept, in its two high bits,
// and the children follow it, the last child first. A leaf nibble has the
// state in its two high bits: 0 is not painted, 1 enforces and 2 blocks.
// FacetsAnnotation::get_triangle_as_string writes the nibbles as upper-case
// hexadecimal digits, each in front of the one before.

// maxPaintText bounds the painting of one triangle, in hexadecimal digits.
// PrusaSlicer has no bound of its own, and it saves again painting of 1.4
// million digits on one triangle as it read it. A digit is one triangle
// PrusaSlicer keeps in memory as it reads the file, so the bound is a safety
// cap well above that: 16 Mi digits, which the reader's bound on model bytes
// holds as well. TriangleSelector bounds the depth of a subdivision by
// nothing but its length, and so does this.
const maxPaintText = 16 << 20

// supportsStates is the highest state of support and seam painting.
const supportsStates = 2

// highBits is the shift to the two high bits of a nibble.
const highBits = 2

// errPaint is why the painting of a triangle does not read.
var (
	errPaintDigit    = errors.New("it has a character that is not an upper-case hexadecimal digit")
	errPaintLong     = errors.New("it is longer than the limit")
	errPaintSide     = errors.New("it splits a triangle on a side that does not exist")
	errPaintState    = errors.New("it paints a state that support and seam painting do not have")
	errPaintShort    = errors.New("it ends before the last triangle")
	errPaintTrailing = errors.New("it goes on after the last triangle")
)

// upperHex reads one digit as get_triangle_as_string writes it.
// set_triangle_from_string reads a lower-case digit as zero.
func upperHex(c byte) (int, bool) {
	switch {
	case c >= '0' && c <= '9':
		return int(c - '0'), true
	case c >= 'A' && c <= 'F':
		return int(c-'A') + 10, true //nolint:mnd // hexadecimal.
	}

	return 0, false
}

// checkPaintText reports whether text is the support or seam painting of one
// triangle as TriangleSelector::deserialize reads it: every triangle of the
// subdivision is complete, nothing follows the last one, and each split names
// a side a triangle has. Its one allocation is a byte for each open split.
func checkPaintText(text string) error {
	if len(text) > maxPaintText {
		return errPaintLong
	}

	var walk paintWalk

	for pos := len(text) - 1; pos >= 0; pos-- {
		code, ok := upperHex(text[pos])
		if !ok {
			return errPaintDigit
		}

		done, err := walk.step(code)

		switch {
		case err != nil:
			return err
		case done && pos > 0:
			return errPaintTrailing
		case done:
			return nil
		}
	}

	return errPaintShort
}

// paintWalk is where a reading of one painted triangle stands: open[d] is
// how many children of the split triangle at depth d are still to come.
type paintWalk struct {
	open []uint8
}

// step reads one nibble and reports whether it completed the triangle.
func (w *paintWalk) step(code int) (bool, error) {
	if sides := code & nibbleSplit; sides != 0 {
		side := code >> highBits
		// set_division takes a side 0 to 2, and 0 for three split sides.
		if side == 3 || sides == 3 && side != 0 {
			return false, errPaintSide
		}

		w.open = append(w.open, uint8(sides+1))

		return false, nil
	}

	if code>>highBits > supportsStates {
		return false, errPaintState
	}

	for len(w.open) > 0 {
		w.open[len(w.open)-1]--
		if w.open[len(w.open)-1] > 0 {
			return false, nil
		}

		w.open = w.open[:len(w.open)-1]
	}

	return true, nil
}

// paintNode is one triangle of a painted triangle's subdivision: a leaf with
// a state, or a split with its children in TriangleSelector's order.
type paintNode struct {
	sides    int
	side     int
	state    int
	children []*paintNode
}

// decodePaintTree reads the painting of one triangle into its subdivision.
func decodePaintTree(text string) (*paintNode, error) {
	if err := checkPaintText(text); err != nil {
		return nil, err
	}

	pos := len(text)

	var read func() *paintNode

	read = func() *paintNode {
		pos--
		code, _ := upperHex(text[pos]) // checkPaintText read every digit

		node := &paintNode{sides: code & nibbleSplit}
		if node.sides == 0 {
			node.state = code >> highBits

			return node
		}

		node.side = code >> highBits
		node.children = make([]*paintNode, node.sides+1)

		for child := node.sides; child >= 0; child-- {
			node.children[child] = read()
		}

		return node
	}

	return read(), nil
}

// encodePaintTree writes a subdivision as get_triangle_as_string does.
func encodePaintTree(root *paintNode) string {
	var nibbles []byte

	var write func(*paintNode)

	write = func(node *paintNode) {
		if node.sides == 0 {
			nibbles = append(nibbles, byte(node.state<<highBits)) //nolint:gosec // a state is 0 to 2.

			return
		}

		nibbles = append(nibbles, byte(node.side<<highBits|node.sides)) //nolint:gosec // both are 0 to 3.
		for child := node.sides; child >= 0; child-- {
			write(node.children[child])
		}
	}

	write(root)

	var out strings.Builder

	out.Grow(len(nibbles))

	for _, nibble := range slices.Backward(nibbles) {
		out.WriteByte("0123456789ABCDEF"[nibble])
	}

	return out.String()
}
