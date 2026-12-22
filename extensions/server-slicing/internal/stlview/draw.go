package stlview

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"math"
)

const (
	// edge is the width and the height of the picture, in pixels. The page of a
	// file shows it at 96 points, and a screen may have three pixels to a point.
	edge = 320
	// samples is how many times a pixel is drawn along each side, which
	// smooths the outline.
	samples = 2
	// side is the width and the height the triangles are drawn at.
	side = edge * samples
	// margin is the share of the picture left clear on each side.
	margin = 0.08
	half   = 0.5
	// patience is how many points of the picture are filled between two looks
	// at whether the caller still waits. A file may hold millions of triangles
	// that each fill the picture.
	patience = 1 << 26
)

// The direction and the colour are those of the pictures the Slicing page
// draws of a plate (ui/src/plate/thumbnails.ts), so a model looks like its
// slices. The light has more contrast. A row of a list shows the picture at 40
// points, and the top, the front and the side are told apart there.
//
//nolint:gochecknoglobals // fixed values Go has no constants for.
var (
	// toCamera points from the model to whoever looks at it: from the front, a
	// little to the right, and from above.
	toCamera = vec{0.25, -1.1, 0.8}.unit()
	toLight  = vec{0.35, -0.55, 1}.unit()
	right    = vec{0, 0, 1}.cross(toCamera).unit()
	up       = toCamera.cross(right)
	// part is the colour of a part, #ff861f.
	part = [3]uint8{0xff, 0x86, 0x1f}
)

const (
	// ambient and direct are how much of its colour a face shows in the shade,
	// and how much the light adds to one that faces it.
	ambient = 0.35
	direct  = 0.75
)

// errFlat reports a model with nothing to draw.
var errFlat = errors.New("the model has no size")

// frame is what the triangles cover, on the model's own axes and as they are
// seen.
type frame struct {
	low, high vec
	// left to right and bottom to top, across the view.
	fromU, toU, fromV, toV float64
	triangles              int
}

func newFrame() *frame {
	inf := math.Inf(1)

	return &frame{
		low: vec{inf, inf, inf}, high: vec{-inf, -inf, -inf},
		fromU: inf, toU: -inf, fromV: inf, toV: -inf,
	}
}

func (f *frame) add(one triangle) {
	f.triangles++

	for _, corner := range one {
		f.low = vec{min(f.low.x, corner.x), min(f.low.y, corner.y), min(f.low.z, corner.z)}
		f.high = vec{max(f.high.x, corner.x), max(f.high.y, corner.y), max(f.high.z, corner.z)}
		u, v := corner.dot(right), corner.dot(up)
		f.fromU, f.toU = min(f.fromU, u), max(f.toU, u)
		f.fromV, f.toV = min(f.fromV, v), max(f.toV, v)
	}
}

// size is the length of the model along each of its axes.
func (f *frame) size() vec { return f.high.sub(f.low) }

// canvas is the picture while it is drawn: how near the surface at each point
// is, and how bright.
type canvas struct {
	near  []float32
	light []float32
	// scale turns millimetres into points, and the middle of the frame is in
	// the middle of the picture.
	scale, midU, midV float64
	filled            int
}

func newCanvas(seen *frame) (*canvas, error) {
	wide := max(seen.toU-seen.fromU, seen.toV-seen.fromV)
	if !(wide > 0) || math.IsInf(wide, 0) {
		return nil, errFlat
	}

	drawn := &canvas{
		near: make([]float32, side*side), light: make([]float32, side*side),
		scale: side * (1 - 2*margin) / wide,
		midU:  (seen.fromU + seen.toU) * half, midV: (seen.fromV + seen.toV) * half,
	}

	for at := range drawn.near {
		drawn.near[at] = float32(math.Inf(-1))
	}

	return drawn, nil
}

// fill draws one triangle over whatever stands behind it.
func (c *canvas) fill(ctx context.Context, one triangle) error {
	normal := one[1].sub(one[0]).cross(one[2].sub(one[0])).unit()
	// Both sides are drawn, as a mirrored part has its triangles turned over.
	if normal.dot(toCamera) < 0 {
		normal = vec{-normal.x, -normal.y, -normal.z}
	}

	bright := float32(ambient + direct*max(0, normal.dot(toLight)))

	var x, y, depth [corners]float64
	for at, corner := range one {
		x[at] = side*half + (corner.dot(right)-c.midU)*c.scale
		y[at] = side*half - (corner.dot(up)-c.midV)*c.scale
		depth[at] = corner.dot(toCamera)
	}

	area := (x[1]-x[0])*(y[2]-y[0]) - (x[2]-x[0])*(y[1]-y[0])
	if area == 0 {
		return nil
	}

	fromX, toX := span(x)
	fromY, toY := span(y)

	c.filled += (toX - fromX + 1) * (toY - fromY + 1)
	if c.filled > patience {
		c.filled = 0

		if err := ctx.Err(); err != nil {
			return fmt.Errorf("draw the model: %w", err)
		}
	}

	for row := fromY; row <= toY; row++ {
		py := float64(row) + half // the middle of the point

		for column := fromX; column <= toX; column++ {
			px := float64(column) + half // the middle of the point
			second := ((px-x[0])*(y[2]-y[0]) - (x[2]-x[0])*(py-y[0])) / area
			third := ((x[1]-x[0])*(py-y[0]) - (px-x[0])*(y[1]-y[0])) / area

			// A point on an edge belongs to both triangles, so no gap shows
			// between them.
			if second < 0 || third < 0 || second+third > 1 {
				continue
			}

			near := float32(depth[0] + second*(depth[1]-depth[0]) + third*(depth[2]-depth[0]))
			if at := row*side + column; near > c.near[at] {
				c.near[at], c.light[at] = near, bright
			}
		}
	}

	return nil
}

// span is the points whose middle may lie between the corners, inside the
// picture.
func span(corner [corners]float64) (int, int) {
	from := math.Floor(min(corner[0], corner[1], corner[2]))
	to := math.Ceil(max(corner[0], corner[1], corner[2]))

	return int(max(0, from)), int(min(side-1, to))
}

// png is the picture, on a clear ground.
func (c *canvas) png() ([]byte, error) {
	picture := image.NewNRGBA(image.Rect(0, 0, edge, edge))
	red, green, blue := linear(part[0]), linear(part[1]), linear(part[2])

	for y := range edge {
		for x := range edge {
			covered, bright := 0, float32(0)

			for down := range samples {
				for across := range samples {
					at := (y*samples+down)*side + x*samples + across
					if !math.IsInf(float64(c.near[at]), -1) {
						covered++
						bright += c.light[at]
					}
				}
			}

			if covered == 0 {
				continue
			}

			mean := float64(bright) / float64(covered)
			picture.SetNRGBA(x, y, color.NRGBA{
				R: shown(red * mean), G: shown(green * mean), B: shown(blue * mean),
				A: uint8(math.MaxUint8 * covered / (samples * samples)),
			})
		}
	}

	var out bytes.Buffer
	if err := png.Encode(&out, picture); err != nil {
		return nil, fmt.Errorf("write the picture: %w", err)
	}

	return out.Bytes(), nil
}

// The sRGB curve, both ways.
const (
	curveEdge  = 0.04045
	curveSlope = 12.92
	curveShift = 0.055
	curvePower = 2.4
)

func linear(shade uint8) float64 {
	value := float64(shade) / math.MaxUint8
	if value <= curveEdge {
		return value / curveSlope
	}

	return math.Pow((value+curveShift)/(1+curveShift), curvePower)
}

func shown(light float64) uint8 {
	light = min(1, light)
	if light <= curveEdge/curveSlope {
		return uint8(math.Round(light * curveSlope * math.MaxUint8))
	}

	return uint8(math.Round(((1+curveShift)*math.Pow(light, 1/curvePower) - curveShift) * math.MaxUint8))
}
