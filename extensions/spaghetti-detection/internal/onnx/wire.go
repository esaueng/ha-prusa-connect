package onnx

import (
	"encoding/binary"
	"errors"
	"fmt"
	"math"
)

// ErrFormat is a file that is not a model this package can read.
var ErrFormat = errors.New("the file is not a readable ONNX model")

// The wire types of the protobuf encoding, which an ONNX file is written in.
const (
	wireVarint  = 0
	wireFixed64 = 1
	wireBytes   = 2
	wireFixed32 = 5

	wireTypeBits = 3
	wireTypeMask = 1<<wireTypeBits - 1
)

// The numbers a tensor may hold, by their ONNX name.
const (
	typeFloat = 1
	typeInt64 = 7

	floatBytes = 4
	int64Bytes = 8
)

// field is one field of a protobuf message: its number, and its value either
// as a number or as bytes.
type field struct {
	number int
	value  uint64
	bytes  []byte
}

// eachField calls visit for every field of the message data, in order.
func eachField(data []byte, visit func(f field) error) error {
	for len(data) > 0 {
		key, n := binary.Uvarint(data)
		if n <= 0 {
			return fmt.Errorf("%w: a field key is cut short", ErrFormat)
		}

		data = data[n:]
		number := int(key >> wireTypeBits)
		f := field{number: number}

		switch key & wireTypeMask {
		case wireVarint:
			if f.value, n = binary.Uvarint(data); n <= 0 {
				return fmt.Errorf("%w: a number is cut short", ErrFormat)
			}
		case wireFixed64:
			if n = int64Bytes; len(data) < n {
				return fmt.Errorf("%w: a number is cut short", ErrFormat)
			}

			f.value = binary.LittleEndian.Uint64(data)
		case wireFixed32:
			if n = floatBytes; len(data) < n {
				return fmt.Errorf("%w: a number is cut short", ErrFormat)
			}

			f.value = uint64(binary.LittleEndian.Uint32(data))
		case wireBytes:
			size, m := binary.Uvarint(data)
			if m <= 0 || size > uint64(len(data)-m) { //nolint:gosec // m is at most the length of data
				return fmt.Errorf("%w: a field runs past the end", ErrFormat)
			}

			n = m + int(size) //nolint:gosec // size is at most the length of data
			f.bytes = data[m:n]
		default:
			return fmt.Errorf("%w: wire type %d", ErrFormat, key&wireTypeMask)
		}

		data = data[n:]

		if err := visit(f); err != nil {
			return err
		}
	}

	return nil
}

// numbers appends the numbers of a repeated integer field, which a writer
// may pack into one run of bytes or write one by one.
func numbers(into []int64, f field) ([]int64, error) {
	if f.bytes == nil {
		return append(into, int64(f.value)), nil //nolint:gosec // the encoding of a negative number
	}

	for data := f.bytes; len(data) > 0; {
		v, n := binary.Uvarint(data)
		if n <= 0 {
			return nil, fmt.Errorf("%w: a list of numbers is cut short", ErrFormat)
		}

		into = append(into, int64(v)) //nolint:gosec // the encoding of a negative number
		data = data[n:]
	}

	return into, nil
}

// attribute is one setting of a node. Which of its fields counts depends on
// the operation.
type attribute struct {
	float  float32
	number int64
	list   []int64
	tensor *Tensor
}

// node is one operation of the graph, with the names of what it reads and
// what it writes.
type node struct {
	op         string
	name       string
	inputs     []string
	outputs    []string
	attributes map[string]attribute
}

// graph is a model as the file states it.
type graph struct {
	nodes     []node
	constants map[string]*Tensor
	inputs    []string
	outputs   []string
}

// The field numbers of the ONNX messages this package reads.
const (
	modelGraph = 7

	graphNode        = 1
	graphInitializer = 5
	graphInput       = 11
	graphOutput      = 12

	nodeInput     = 1
	nodeOutput    = 2
	nodeName      = 3
	nodeOp        = 4
	nodeAttribute = 5

	attributeName   = 1
	attributeFloat  = 2
	attributeInt    = 3
	attributeTensor = 5
	attributeInts   = 8

	tensorDims   = 1
	tensorType   = 2
	tensorFloats = 4
	tensorInts   = 7
	tensorName   = 8
	tensorRaw    = 9

	valueName = 1
)

// parse reads the bytes of an ONNX file.
func parse(data []byte) (*graph, error) {
	g := &graph{constants: map[string]*Tensor{}}
	found := false

	err := eachField(data, func(f field) error {
		if f.number != modelGraph {
			return nil
		}

		found = true

		return eachField(f.bytes, g.read)
	})
	if err != nil {
		return nil, err
	}

	if !found || len(g.nodes) == 0 {
		return nil, fmt.Errorf("%w: it holds no graph", ErrFormat)
	}

	return g, nil
}

// read takes one field of the graph message.
func (g *graph) read(f field) error {
	switch f.number {
	case graphNode:
		n, err := parseNode(f.bytes)
		if err != nil {
			return err
		}

		g.nodes = append(g.nodes, n)
	case graphInitializer:
		name, t, err := parseTensor(f.bytes)
		if err != nil {
			return err
		}

		g.constants[name] = t
	case graphInput:
		return eachField(f.bytes, func(f field) error {
			if f.number == valueName {
				g.inputs = append(g.inputs, string(f.bytes))
			}

			return nil
		})
	case graphOutput:
		return eachField(f.bytes, func(f field) error {
			if f.number == valueName {
				g.outputs = append(g.outputs, string(f.bytes))
			}

			return nil
		})
	}

	return nil
}

func parseNode(data []byte) (node, error) {
	n := node{attributes: map[string]attribute{}}

	err := eachField(data, func(f field) error {
		switch f.number {
		case nodeInput:
			n.inputs = append(n.inputs, string(f.bytes))
		case nodeOutput:
			n.outputs = append(n.outputs, string(f.bytes))
		case nodeName:
			n.name = string(f.bytes)
		case nodeOp:
			n.op = string(f.bytes)
		case nodeAttribute:
			name, a, err := parseAttribute(f.bytes)
			if err != nil {
				return err
			}

			n.attributes[name] = a
		}

		return nil
	})

	return n, err
}

func parseAttribute(data []byte) (string, attribute, error) {
	var (
		name string
		a    attribute
	)

	err := eachField(data, func(f field) error {
		var err error

		switch f.number {
		case attributeName:
			name = string(f.bytes)
		case attributeFloat:
			a.float = math.Float32frombits(uint32(f.value)) //nolint:gosec // the field is 32 bits wide
		case attributeInt:
			a.number = int64(f.value) //nolint:gosec // the encoding of a negative number
		case attributeInts:
			a.list, err = numbers(a.list, f)
		case attributeTensor:
			_, a.tensor, err = parseTensor(f.bytes)
		}

		return err
	})

	return name, a, err
}

func parseTensor(data []byte) (string, *Tensor, error) {
	var (
		name     string
		dims     []int64
		kind     uint64
		raw      []byte
		floats   []float32
		integers []int64
	)

	err := eachField(data, func(f field) error {
		var err error

		switch f.number {
		case tensorDims:
			dims, err = numbers(dims, f)
		case tensorType:
			kind = f.value
		case tensorFloats:
			floats = appendFloats(floats, f)
		case tensorInts:
			integers, err = numbers(integers, f)
		case tensorName:
			name = string(f.bytes)
		case tensorRaw:
			raw = f.bytes
		}

		return err
	})
	if err != nil {
		return "", nil, err
	}

	t := &Tensor{Shape: make([]int, len(dims))}
	for i, d := range dims {
		t.Shape[i] = int(d)
	}

	switch kind {
	case typeFloat:
		if t.Floats = floats; raw != nil {
			t.Floats = rawFloats(raw)
		}
	case typeInt64:
		if t.Ints = integers; raw != nil {
			t.Ints = rawInts(raw)
		}
	default:
		return "", nil, fmt.Errorf("%w: tensor %q holds numbers of type %d", ErrFormat, name, kind)
	}

	if got := len(t.Floats) + len(t.Ints); got != t.size() || got == 0 {
		return "", nil, fmt.Errorf("%w: tensor %q of shape %v holds %d numbers", ErrFormat, name, t.Shape, got)
	}

	return name, t, nil
}

func appendFloats(into []float32, f field) []float32 {
	if f.bytes == nil {
		return append(into, math.Float32frombits(uint32(f.value))) //nolint:gosec // the field is 32 bits wide
	}

	return append(into, rawFloats(f.bytes)...)
}

func rawFloats(raw []byte) []float32 {
	out := make([]float32, len(raw)/floatBytes)
	for i := range out {
		out[i] = math.Float32frombits(binary.LittleEndian.Uint32(raw[i*floatBytes:]))
	}

	return out
}

func rawInts(raw []byte) []int64 {
	out := make([]int64, len(raw)/int64Bytes)
	for i := range out {
		bits := binary.LittleEndian.Uint64(raw[i*int64Bytes:])
		out[i] = int64(bits) //nolint:gosec // the encoding of a negative number
	}

	return out
}
