package onnx_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"math"
	"os"
	"testing"

	"github.com/esaueng/spaghetti-detection/internal/onnx"
)

// reference is what ONNX Runtime answers for ops.onnx (testdata/make.py).
type reference struct {
	Input  []float32 `json:"input"`
	Output []float32 `json:"output"`
}

func readReference(t *testing.T) ([]byte, reference) {
	t.Helper()

	model, err := os.ReadFile("../../testdata/ops.onnx")
	if err != nil {
		t.Fatal(err)
	}

	raw, err := os.ReadFile("../../testdata/ops.json")
	if err != nil {
		t.Fatal(err)
	}

	var want reference
	if err = json.Unmarshal(raw, &want); err != nil {
		t.Fatal(err)
	}

	return model, want
}

// The model of the test is a chain of every operation, so a wrong one changes
// the answer. Any number of workers has to give the same.
func TestEveryOperationAnswersWhatONNXRuntimeAnswers(t *testing.T) {
	t.Parallel()

	data, want := readReference(t)

	for _, workers := range []int{1, 3, 16} {
		model, err := onnx.Load(data, workers)
		if err != nil {
			t.Fatalf("load: %v", err)
		}

		// Twice, because a model keeps nothing between runs.
		for range 2 {
			input := &onnx.Tensor{Shape: []int{1, 3, 32, 24}, Floats: want.Input}

			got, wrong := model.Run(t.Context(), input)
			if wrong != nil {
				t.Fatalf("run with %d workers: %v", workers, wrong)
			}

			if len(got.Floats) != len(want.Output) {
				t.Fatalf("%d numbers instead of %d", len(got.Floats), len(want.Output))
			}

			for i, v := range got.Floats {
				if math.Abs(float64(v-want.Output[i])) > 2e-5 {
					t.Errorf("with %d workers number %d is %v and ONNX Runtime says %v", workers, i, v, want.Output[i])
				}
			}
		}
	}
}

// A download is checked by its digest before it is read here. A file that is
// cut short is refused all the same, and never ends the process.
func TestAFileCutShortIsRefused(t *testing.T) {
	t.Parallel()

	data, _ := readReference(t)

	for size := 0; size < len(data)-1; size += 211 {
		if _, err := onnx.Load(data[:size], 1); err == nil {
			t.Fatalf("a model of %d of its %d bytes was loaded", size, len(data))
		}
	}
}

func TestAnUnknownOperationIsNamed(t *testing.T) {
	t.Parallel()

	data, _ := readReference(t)

	_, err := onnx.Load(bytes.ReplaceAll(data, []byte("\x22\x03Erf"), []byte("\x22\x03Cos")), 1)
	if !errors.Is(err, onnx.ErrUnsupported) {
		t.Fatalf("a model with Cos in it answered %v", err)
	}
}

func TestAPictureOfAnotherSizeIsRefused(t *testing.T) {
	t.Parallel()

	data, _ := readReference(t)

	model, err := onnx.Load(data, 1)
	if err != nil {
		t.Fatal(err)
	}

	if _, err = model.Run(t.Context(), onnx.NewFloats(1, 3, 16, 24)); !errors.Is(err, onnx.ErrShape) {
		t.Fatalf("a picture half as high answered %v", err)
	}
}

func TestARunStopsWithItsContext(t *testing.T) {
	t.Parallel()

	data, want := readReference(t)

	model, err := onnx.Load(data, 1)
	if err != nil {
		t.Fatal(err)
	}

	ctx, cancel := context.WithCancel(t.Context())
	cancel()

	input := &onnx.Tensor{Shape: []int{1, 3, 32, 24}, Floats: want.Input}
	if _, err = model.Run(ctx, input); !errors.Is(err, context.Canceled) {
		t.Fatalf("a run nobody waits for answered %v", err)
	}
}
