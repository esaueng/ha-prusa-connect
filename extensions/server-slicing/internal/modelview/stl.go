package modelview

import (
	"bufio"
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"math"
	"strconv"
)

const (
	// headerBytes is the text a binary STL starts with, and the count of its
	// triangles after it.
	headerBytes = 80 + 4
	// triangleBytes is one triangle of a binary STL: its normal, its three
	// corners and two bytes nobody uses.
	triangleBytes = 50
	// normalBytes is how much of it comes before the corners. The normal is
	// left unread, because many programs write a wrong one or zeros.
	normalBytes = 12
	// batch is how many triangles are read at once, about a megabyte.
	batch = 20_000
	// lineBytes is the longest line of a text STL that is read.
	lineBytes = 64 << 10
	// corners is how many corners a triangle has.
	corners = 3
)

// ErrNotSTL reports a file that holds no triangles as an STL writes them.
var ErrNotSTL = errors.New("the file is not an STL")

// vec is a point or a direction, in the millimetres every slicer takes an STL
// to be in.
type vec struct{ x, y, z float64 }

func (a vec) sub(b vec) vec     { return vec{a.x - b.x, a.y - b.y, a.z - b.z} }
func (a vec) dot(b vec) float64 { return a.x*b.x + a.y*b.y + a.z*b.z }

func (a vec) cross(b vec) vec {
	return vec{a.y*b.z - a.z*b.y, a.z*b.x - a.x*b.z, a.x*b.y - a.y*b.x}
}

func (a vec) unit() vec {
	length := math.Sqrt(a.dot(a))
	if length == 0 {
		return vec{}
	}

	return vec{a.x / length, a.y / length, a.z / length}
}

func (a vec) finite() bool {
	sum := a.x + a.y + a.z

	return !math.IsNaN(sum) && !math.IsInf(sum, 0)
}

type triangle [corners]vec

// eachSTL calls take for every triangle of the file, in the order of the file.
// It holds one batch at a time, so a large file costs no more memory than a
// small one.
func eachSTL(ctx context.Context, file io.ReaderAt, size int64, take func(triangle) error) error {
	header := make([]byte, headerBytes)

	read, err := file.ReadAt(header, 0)
	if err != nil && !errors.Is(err, io.EOF) {
		return fmt.Errorf("read the start of the file: %w", err)
	}

	header = header[:read]

	if len(header) == headerBytes {
		count := int64(binary.LittleEndian.Uint32(header[headerBytes-4:]))
		needs := headerBytes + count*triangleBytes

		// The length settles it. A binary file may start with the word a text
		// one starts with, and some programs write a few bytes too many.
		if needs == size || (count > 0 && needs < size && !startsAsText(header)) {
			return eachBinary(ctx, file, count, take)
		}
	}

	if !startsAsText(header) {
		return ErrNotSTL
	}

	return eachText(ctx, io.NewSectionReader(file, 0, size), take)
}

func startsAsText(header []byte) bool {
	return bytes.HasPrefix(bytes.ToLower(bytes.TrimLeft(header, " \t\r\n\ufeff")), []byte("solid"))
}

func eachBinary(ctx context.Context, file io.ReaderAt, count int64, take func(triangle) error) error {
	buffer := make([]byte, min(count, batch)*triangleBytes)

	for done := int64(0); done < count; {
		if err := ctx.Err(); err != nil {
			return fmt.Errorf("read the triangles: %w", err)
		}

		piece := buffer[:min(count-done, batch)*triangleBytes]
		// A full piece at the end of the file may come with io.EOF.
		if read, err := file.ReadAt(piece, headerBytes+done*triangleBytes); read < len(piece) {
			return fmt.Errorf("read the triangles: %w", err)
		}

		for ; len(piece) > 0; piece = piece[triangleBytes:] {
			var one triangle

			at := piece[normalBytes:]
			for corner := range one {
				one[corner] = vec{single(at), single(at[4:]), single(at[8:])}
				at = at[normalBytes:]
			}

			if err := take(one); err != nil {
				return err
			}

			done++
		}
	}

	return nil
}

func single(raw []byte) float64 {
	return float64(math.Float32frombits(binary.LittleEndian.Uint32(raw)))
}

func eachText(ctx context.Context, file io.Reader, take func(triangle) error) error {
	lines := bufio.NewScanner(bufio.NewReaderSize(file, batch*triangleBytes))
	lines.Buffer(make([]byte, 0, lineBytes), lineBytes)

	var (
		one  triangle
		held int
		seen int
	)

	for lines.Scan() {
		fields := bytes.Fields(lines.Bytes())
		if len(fields) == 0 {
			continue
		}

		switch {
		case bytes.EqualFold(fields[0], []byte("facet")):
			held = 0
		case bytes.EqualFold(fields[0], []byte("vertex")) && len(fields) > corners && held < corners:
			corner, err := cornerOf(fields[1:])
			if err != nil {
				return err
			}

			one[held] = corner
			held++

			if held < corners {
				continue
			}

			if seen++; seen%batch == 0 && ctx.Err() != nil {
				return fmt.Errorf("read the triangles: %w", ctx.Err())
			}

			if err = take(one); err != nil {
				return err
			}
		}
	}

	if err := lines.Err(); err != nil {
		return fmt.Errorf("%w: %w", ErrNotSTL, err)
	}

	return nil
}

func cornerOf(fields [][]byte) (vec, error) {
	var values [corners]float64

	for at := range values {
		value, err := strconv.ParseFloat(string(fields[at]), 64)
		if err != nil {
			return vec{}, fmt.Errorf("%w: %q is not a number", ErrNotSTL, fields[at])
		}

		values[at] = value
	}

	return vec{values[0], values[1], values[2]}, nil
}
