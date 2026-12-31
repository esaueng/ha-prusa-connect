// Package vision scores one camera picture for a failed print.
//
// It holds the steps between a picture and a model: which parts of the
// picture the model looks at, how large, and in what numbers. The steps
// follow the published description of the PrintGuard models, because a model
// answers sensibly only for pictures prepared the way it was trained on.
package vision

import (
	"context"
	"errors"
	"fmt"
	"image"
	"math"

	"github.com/esaueng/spaghetti-detection/internal/onnx"
)

// ErrPicture is a picture too small or too thin to look at.
var ErrPicture = errors.New("the picture is too small to look at")

// The sizes the models take their pictures in. A square is made slightly
// larger first and its middle is cut out.
const (
	mainSide      = 224
	mainShrink    = 256
	screenSide    = 256
	screenShrink  = 293
	shortestSide  = 64
	longestAspect = 6
)

// overlap is how much of a square two neighbours share, so that a failure on
// the seam is whole in one of them.
const overlap = 0.2

// The brightness and spread of each colour over the pictures the models were
// trained on.
var (
	colourMean   = [channels]float32{0.485, 0.456, 0.406}
	colourSpread = [channels]float32{0.229, 0.224, 0.225}
)

// Runner is a loaded model.
type Runner interface {
	Run(ctx context.Context, input *onnx.Tensor) (*onnx.Tensor, error)
}

// Scorer looks at pictures with the three models of one detector.
type Scorer struct {
	// Main answers how likely a square shows a failure.
	Main Runner
	// Screen is a smaller model that passes on the squares worth a closer
	// look. Its answer is a pair: a likelihood, and how sure it is.
	Screen Runner
	// Verify looks at the whole picture at once, to confirm a failure.
	Verify Runner
	// PassFrom is the least sureness of Screen that passes a square on.
	PassFrom float32
}

// Score is how likely the picture shows a failed print, from 0 to 1: the
// highest answer over the squares of the picture. A square Screen does not
// pass on counts as 0.
func (s Scorer) Score(ctx context.Context, img image.Image) (float64, error) {
	r, err := usable(img)
	if err != nil {
		return 0, err
	}

	worst := 0.0

	for _, square := range squares(r) {
		out, wrong := s.Screen.Run(ctx, tensorOf(square.middle(screenShrink, screenSide)))
		if wrong != nil {
			return 0, fmt.Errorf("screen the picture: %w", wrong)
		}

		const pair = 2
		if len(out.Floats) != pair {
			return 0, fmt.Errorf("%w: the screening model answers %d numbers", onnx.ErrShape, len(out.Floats))
		}

		if out.Floats[1] < s.PassFrom {
			continue
		}

		risk, wrong := likelihood(ctx, s.Main, square.middle(mainShrink, mainSide))
		if wrong != nil {
			return 0, wrong
		}

		worst = max(worst, risk)
	}

	return worst, nil
}

// Confirm is how likely the picture shows a failed print when the model sees
// all of it at once.
func (s Scorer) Confirm(ctx context.Context, img image.Image) (float64, error) {
	r, err := usable(img)
	if err != nil {
		return 0, err
	}

	return likelihood(ctx, s.Verify, r.resize(mainSide, mainSide))
}

// usable reads a picture, unless it is a sliver nothing can be told from.
func usable(img image.Image) (raster, error) {
	w, h := img.Bounds().Dx(), img.Bounds().Dy()
	if min(w, h) < shortestSide || max(w, h) > longestAspect*min(w, h) {
		return raster{}, fmt.Errorf("%w: %d by %d", ErrPicture, w, h)
	}

	return rasterOf(img), nil
}

// likelihood runs a model that answers one number between 0 and 1.
func likelihood(ctx context.Context, m Runner, r raster) (float64, error) {
	out, err := m.Run(ctx, tensorOf(r))
	if err != nil {
		return 0, fmt.Errorf("look at the picture: %w", err)
	}

	if len(out.Floats) != 1 {
		return 0, fmt.Errorf("%w: the model answers %d numbers", onnx.ErrShape, len(out.Floats))
	}

	v := float64(out.Floats[0])
	if math.IsNaN(v) || v < 0 || v > 1 {
		return 0, fmt.Errorf("%w: the model answers %v", onnx.ErrShape, v)
	}

	return v, nil
}

// squares cuts a picture into the fewest squares that cover it with the
// overlap between them, spread evenly along its longer side.
func squares(r raster) []raster {
	side := min(r.width, r.height)
	room := max(r.width, r.height) - side

	n := 1 + int(math.Ceil(float64(room)/(float64(side)*(1-overlap))))
	if n == 1 {
		return []raster{r}
	}

	out := make([]raster, n)

	for i := range out {
		at := int(math.Round(float64(room) * float64(i) / float64(n-1)))
		if r.width > r.height {
			out[i] = r.crop(at, 0, side, side)
		} else {
			out[i] = r.crop(0, at, side, side)
		}
	}

	return out
}

// middle shrinks a picture until its shorter side is shrink, and cuts a square
// of side out of its middle.
func (r raster) middle(shrink, side int) raster {
	w, h := shrink, shrink
	if r.width > r.height {
		w = shrink * r.width / r.height
	} else {
		h = shrink * r.height / r.width
	}

	return r.resize(w, h).crop(offset(w, side), offset(h, side), side, side)
}

// half of what is cut off is on each side.
const half = 0.5

func offset(from, side int) int { return int(math.RoundToEven(float64(from-side) * half)) }

// tensorOf turns a picture into the numbers a model reads: one plane per
// colour, each centred and scaled the way the training pictures were.
func tensorOf(r raster) *onnx.Tensor {
	t := onnx.NewFloats(1, channels, r.height, r.width)
	plane := r.width * r.height

	for c := range channels {
		into := t.Floats[c*plane:][:plane]
		for i := range into {
			into[i] = (float32(r.pixels[i*channels+c])/math.MaxUint8 - colourMean[c]) / colourSpread[c]
		}
	}

	return t
}
