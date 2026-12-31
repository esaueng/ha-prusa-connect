// Package onnx runs a trained image model from an ONNX file on the processor
// of this server.
//
// It knows the operations the models of this module use and refuses a file
// that needs another one. It is written in plain Go, so that the module needs
// no library beside it and builds for every platform the server runs on.
package onnx

import (
	"context"
	"fmt"
	"slices"
)

// step is one operation of a loaded model. The numbers are places in the list
// of values.
type step struct {
	node    *node
	run     operation
	inputs  []int
	outputs []int
	// done are the values nothing reads after this step, so that their memory
	// is free for the next ones.
	done []int
}

// Model is a loaded model. It keeps no state between runs and may run more
// than once at a time.
type Model struct {
	engine    engine
	steps     []step
	constants []*Tensor
	input     int
	output    int
}

// Load reads a model with one input and one output. A run spreads over at
// most workers goroutines.
func Load(data []byte, workers int) (*Model, error) {
	g, err := parse(data)
	if err != nil {
		return nil, err
	}

	inputs := slices.DeleteFunc(slices.Clone(g.inputs), func(name string) bool { return g.constants[name] != nil })
	if len(inputs) != 1 || len(g.outputs) != 1 {
		return nil, fmt.Errorf("%w: a model with %d inputs and %d outputs", ErrUnsupported, len(inputs), len(g.outputs))
	}

	m := &Model{engine: engine{workers: max(workers, 1)}}
	places := map[string]int{}
	place := func(name string) int {
		at, ok := places[name]
		if !ok {
			at = len(m.constants)
			places[name] = at
			m.constants = append(m.constants, nil)
		}

		return at
	}

	for name, t := range g.constants {
		m.constants[place(name)] = t
	}

	m.input = place(inputs[0])

	for i := range g.nodes {
		if err = m.add(&g.nodes[i], places, place); err != nil {
			return nil, err
		}
	}

	output, ok := places[g.outputs[0]]
	if !ok {
		return nil, fmt.Errorf("%w: nothing computes the output %q", ErrFormat, g.outputs[0])
	}

	m.output = output
	m.release()

	return m, nil
}

// Run computes the output for one input. It stops between two operations when
// ctx ends.
func (m *Model) Run(ctx context.Context, input *Tensor) (*Tensor, error) {
	values := slices.Clone(m.constants)
	values[m.input] = input

	for i := range m.steps {
		if err := ctx.Err(); err != nil {
			return nil, err
		}

		s := &m.steps[i]

		out, err := m.compute(s, values)
		if err != nil {
			return nil, err
		}

		for k, at := range s.outputs {
			values[at] = out[k]
		}

		for _, at := range s.done {
			values[at] = nil
		}
	}

	return values[m.output], nil
}

// add appends one node. A node that reads constants alone is computed now,
// and its result is one more constant.
func (m *Model) add(n *node, places map[string]int, place func(name string) int) error {
	run, ok := operations[n.op]
	if !ok {
		return fmt.Errorf("%w: %s", ErrUnsupported, n.op)
	}

	s := step{node: n, run: run}
	fixed := true

	for _, name := range n.inputs {
		at, computed := places[name]
		if !computed {
			return fmt.Errorf("%w: %s reads %q before it is computed", ErrFormat, n.op, name)
		}

		fixed = fixed && m.constants[at] != nil
		s.inputs = append(s.inputs, at)
	}

	for _, name := range n.outputs {
		s.outputs = append(s.outputs, place(name))
	}

	if !fixed {
		m.steps = append(m.steps, s)

		return nil
	}

	out, err := m.compute(&s, m.constants)
	if err != nil {
		return err
	}

	for k, at := range s.outputs {
		m.constants[at] = out[k]
	}

	return nil
}

// compute runs one step over values.
func (m *Model) compute(s *step, values []*Tensor) ([]*Tensor, error) {
	in := make([]*Tensor, len(s.inputs))

	for i, at := range s.inputs {
		if in[i] = values[at]; in[i] == nil {
			return nil, fmt.Errorf("%w: %s reads a value that is not there", ErrFormat, s.node.op)
		}
	}

	out, err := s.run(m.engine, s.node, in)
	if err != nil {
		return nil, fmt.Errorf("%s %s: %w", s.node.op, s.node.name, err)
	}

	if len(out) < len(s.outputs) {
		return nil, fmt.Errorf("%w: %s has %d outputs", ErrUnsupported, s.node.op, len(s.outputs))
	}

	return out, nil
}

// release notes, for each step, the values it is the last to read, and drops
// the constants no step reads.
func (m *Model) release() {
	read := make([]bool, len(m.constants))
	read[m.output] = true

	for i := len(m.steps) - 1; i >= 0; i-- {
		for _, at := range m.steps[i].inputs {
			if read[at] {
				continue
			}

			read[at] = true

			if m.constants[at] == nil {
				m.steps[i].done = append(m.steps[i].done, at)
			}
		}
	}

	for at := range m.constants {
		if !read[at] {
			m.constants[at] = nil
		}
	}
}
