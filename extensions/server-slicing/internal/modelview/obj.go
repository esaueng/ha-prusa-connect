package modelview

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"math"
	"strconv"
)

const (
	// MaxOBJBytes is the longest OBJ that is read, about two and a half
	// million triangles.
	MaxOBJBytes = 128 << 20
	// maxPoints is how many points one OBJ may list. They stay in memory
	// while the file is drawn, at 12 bytes each.
	maxPoints = 5_000_000
	// objLineBytes is the longest line that is read. The corners of a face
	// stand on one line, and a face may have thousands.
	objLineBytes = 1 << 20
	// looks is how much work is done between two looks at whether the caller
	// still waits: lines read, or corners compared while a face is cut.
	looks = 1 << 16
)

// ErrNotOBJ reports a file that holds no faces as an OBJ writes them.
var ErrNotOBJ = errors.New("the file is not an OBJ")

// point is a corner as an OBJ is kept in memory. A single holds a model of a
// kilometre to a tenth of a millimetre.
type point [3]float32

func (p point) vec() vec { return vec{float64(p[0]), float64(p[1]), float64(p[2])} }

// pointsOf reads the points of the file. A face may name one that comes after
// it, so they are read before the faces.
func pointsOf(ctx context.Context, file io.ReaderAt, size int64) ([]point, error) {
	var points []point

	err := eachLine(ctx, file, size, func(fields [][]byte) error {
		if string(fields[0]) != "v" {
			return nil
		}

		if len(points) == maxPoints {
			return fmt.Errorf("%w: it lists over %d points", ErrTooLarge, maxPoints)
		}

		var one point

		if len(fields) <= len(one) {
			return fmt.Errorf("%w: a point has %d numbers", ErrNotOBJ, len(fields)-1)
		}

		// What follows the three is a weight or a colour.
		for at := range one {
			value, err := strconv.ParseFloat(string(fields[1+at]), 32)
			if err != nil && !errors.Is(err, strconv.ErrRange) {
				return fmt.Errorf("%w: %q is not a number", ErrNotOBJ, fields[1+at])
			}

			one[at] = float32(value)
		}

		points = append(points, one)

		return nil
	})

	return points, err
}

// eachOBJ calls take for every triangle of the faces, in the order of the
// file.
func eachOBJ(
	ctx context.Context, file io.ReaderAt, size int64, points []point, take func(triangle) error,
) error {
	var (
		face  cutter
		known int
	)

	return eachLine(ctx, file, size, func(fields [][]byte) error {
		switch string(fields[0]) {
		case "v":
			known++
		case "f":
			face.corners = face.corners[:0]

			for _, field := range fields[1:] {
				at, err := pointAt(field, known, len(points))
				if err != nil {
					return err
				}

				face.corners = append(face.corners, points[at].vec())
			}

			return face.cut(ctx, take)
		}

		return nil
	})
}

// pointAt reads one corner of a face, such as 7, 7/2 or 7/2/5. The first
// number is the point, counted from 1. A negative one counts back from the
// last point above the face.
func pointAt(field []byte, known, points int) (int, error) {
	name, _, _ := bytes.Cut(field, []byte("/"))

	at, err := strconv.Atoi(string(name))
	if err != nil {
		return 0, fmt.Errorf("%w: a face names the corner %q", ErrNotOBJ, field)
	}

	if at < 0 {
		at += known
	} else {
		at--
	}

	if at < 0 || at >= points {
		return 0, fmt.Errorf("%w: a face names the corner %q of %d points", ErrNotOBJ, field, points)
	}

	return at, nil
}

// eachLine calls take with the words of every line that has one. A line that
// ends with a backslash goes on in the next one.
func eachLine(ctx context.Context, file io.ReaderAt, size int64, take func(fields [][]byte) error) error {
	lines := bufio.NewScanner(bufio.NewReaderSize(io.NewSectionReader(file, 0, size), batch*triangleBytes))
	lines.Buffer(nil, objLineBytes)

	var (
		fields [][]byte
		parts  joiner
	)

	for seen := 1; lines.Scan(); seen++ {
		if seen%looks == 0 && ctx.Err() != nil {
			break
		}

		line, err := parts.join(bytes.TrimSpace(lines.Bytes()))
		if err != nil {
			return err
		}

		fields = fields[:0]
		for field := range bytes.FieldsSeq(line) {
			fields = append(fields, field)
		}

		if len(fields) == 0 {
			continue
		}

		if err = take(fields); err != nil {
			return err
		}
	}

	if err := ctx.Err(); err != nil {
		return fmt.Errorf("read the model: %w", err)
	}

	if err := lines.Err(); errors.Is(err, bufio.ErrTooLong) {
		return fmt.Errorf("%w: a line is over %d bytes", ErrNotOBJ, objLineBytes)
	} else if err != nil {
		return fmt.Errorf("read the model: %w", err)
	}

	return nil
}

// joiner puts a line together that goes on over several.
type joiner struct {
	held []byte
	more bool
}

// join answers the line that ends with this one. It is empty for a comment and
// for a line that goes on.
func (j *joiner) join(line []byte) ([]byte, error) {
	if !j.more {
		j.held = j.held[:0]
	}

	// A comment may follow a face on its line, and may end with a backslash of
	// its own, as a path does.
	line, _, _ = bytes.Cut(line, []byte("#"))

	start, more := bytes.CutSuffix(line, []byte(`\`))
	if !more && !j.more {
		return line, nil
	}

	if len(j.held)+len(start) > objLineBytes {
		return nil, fmt.Errorf("%w: a line is over %d bytes", ErrNotOBJ, objLineBytes)
	}

	j.held = append(append(j.held, start...), ' ')

	if j.more = more; more {
		return nil, nil
	}

	return j.held, nil
}

// flat is a corner of a face on the plane of the face.
type flat struct{ u, v float64 }

// turn is twice the area of the triangle a, b, c, and positive when it turns
// to the left.
func turn(a, b, c flat) float64 { return (b.u-a.u)*(c.v-a.v) - (c.u-a.u)*(b.v-a.v) }

// cutter cuts faces into triangles. It keeps its slices from one face to the
// next.
type cutter struct {
	corners []vec
	flats   []flat
	left    []int
	work    int
}

// cut calls take for the triangles of the face, two fewer than it has corners.
// A face may be hollow on one side, as the front of an L is, so a triangle is
// cut off only where no other corner lies inside it.
func (c *cutter) cut(ctx context.Context, take func(triangle) error) error {
	if len(c.corners) < corners {
		return nil
	}

	c.left = c.left[:0]
	for at := range c.corners {
		c.left = append(c.left, at)
	}

	// A face that covers no area has no plane, and draws nothing either way.
	if len(c.corners) > corners && c.flatten() {
		for at := 0; len(c.left) > corners; {
			found, err := c.ear(ctx, at)
			if err != nil {
				return err
			}

			// A face that crosses itself may have none.
			if found < 0 {
				break
			}

			before, after := c.around(found)
			if err = take(triangle{c.corners[before], c.corners[c.left[found]], c.corners[after]}); err != nil {
				return err
			}

			c.left = append(c.left[:found], c.left[found+1:]...)
			at = found
		}
	}

	for at := 2; at < len(c.left); at++ {
		one := triangle{c.corners[c.left[0]], c.corners[c.left[at-1]], c.corners[c.left[at]]}
		if err := take(one); err != nil {
			return err
		}
	}

	return nil
}

// around is the corners before and after the one at a place of left.
func (c *cutter) around(at int) (int, int) {
	count := len(c.left)

	return c.left[(at+count-1)%count], c.left[(at+1)%count]
}

// flatten puts the corners on the plane of the face, turning to the left. It
// is false for a face with no area.
func (c *cutter) flatten() bool {
	var normal vec

	last := c.corners[len(c.corners)-1]
	for _, corner := range c.corners {
		turned := last.sub(c.corners[0]).cross(corner.sub(c.corners[0]))
		normal = vec{normal.x + turned.x, normal.y + turned.y, normal.z + turned.z}
		last = corner
	}

	x, y, z := math.Abs(normal.x), math.Abs(normal.y), math.Abs(normal.z)
	if !(max(x, y, z) > 0) {
		return false
	}

	c.flats = c.flats[:0]

	// The face is seen along the axis it faces most, from its front.
	for _, corner := range c.corners {
		var (
			one   flat
			front float64
		)

		switch {
		case z >= x && z >= y:
			one, front = flat{corner.x, corner.y}, normal.z
		case x >= y:
			one, front = flat{corner.y, corner.z}, normal.x
		default:
			one, front = flat{corner.z, corner.x}, normal.y
		}

		if front < 0 {
			one = flat{one.v, one.u}
		}

		c.flats = append(c.flats, one)
	}

	return true
}

// ear is the first place of left, from from on, whose corner can be cut off,
// or -1.
func (c *cutter) ear(ctx context.Context, from int) (int, error) {
	for step := range c.left {
		if c.work += len(c.left); c.work > looks {
			c.work = 0

			if err := ctx.Err(); err != nil {
				return -1, fmt.Errorf("cut a face: %w", err)
			}
		}

		at := (from + step) % len(c.left)
		if c.isEar(at) {
			return at, nil
		}
	}

	return -1, nil
}

func (c *cutter) isEar(at int) bool {
	before, after := c.around(at)
	first, tip, last := c.flats[before], c.flats[c.left[at]], c.flats[after]

	area := turn(first, tip, last)
	if area <= 0 {
		return area == 0 // a corner on a straight side, which takes nothing away
	}

	for _, other := range c.left {
		one := c.flats[other]
		if one == first || one == tip || one == last {
			continue
		}

		if turn(first, tip, one) >= 0 && turn(tip, last, one) >= 0 && turn(last, first, one) >= 0 {
			return false
		}
	}

	return true
}
