package onnx

import (
	"math"
	"sync"
)

// The matrix product works on small tiles that fit the registers of a
// processor: tileRows rows of the left matrix by tileColumns columns of the
// right one. blockDepth and blockRows bound how much of the two matrices is in
// use at a time, so that it stays in the processor's caches.
const (
	tileRows    = 2
	tileColumns = 4
	tileSize    = tileRows * tileColumns
	blockDepth  = 256
	blockRows   = 64
)

// matmul adds the product of a (rows x depth) and b (depth x columns) to out
// (rows x columns), all three stored row by row.
func (e engine) matmul(rows, depth, columns int, a, b, out []float32) {
	if rows == 0 || depth == 0 || columns == 0 {
		return
	}

	panels := (columns + tileColumns - 1) / tileColumns
	packed := make([]float32, panels*tileColumns*min(depth, blockDepth))

	for from := 0; from < depth; from += blockDepth {
		k := min(blockDepth, depth-from)

		e.parallel(panels, func(lo, hi int) {
			for p := lo; p < hi; p++ {
				packColumns(packed[p*tileColumns*k:][:tileColumns*k], b[from*columns:], columns, p*tileColumns, k)
			}
		})

		blocks := (rows + blockRows - 1) / blockRows
		e.parallel(blocks*panels, func(lo, hi int) {
			left := make([]float32, blockRows*k)
			loaded := -1

			for i := lo; i < hi; i++ {
				block, p := i/panels, i%panels
				first := block * blockRows
				m := min(blockRows, rows-first)

				if block != loaded {
					packRows(left, a[first*depth+from:], depth, m, k)
					loaded = block
				}

				tiles(left, packed[p*tileColumns*k:][:tileColumns*k], m, min(tileColumns, columns-p*tileColumns),
					out[first*columns+p*tileColumns:], columns)
			}
		})
	}
}

// packColumns copies k rows of tileColumns columns of b, from column at, into
// one run. A column past the edge is zero.
func packColumns(into, b []float32, columns, at, k int) {
	n := min(tileColumns, columns-at)
	for r := range k {
		copy(into[r*tileColumns:][:tileColumns], b[r*columns+at:][:n])
	}
}

// packRows copies m rows of k numbers of a, tileRows rows woven into one run
// at a time. A row past the edge is zero.
func packRows(into, a []float32, stride, m, k int) {
	for r := 0; r < m; r += tileRows {
		run := into[r*k:][:tileRows*k]
		first := a[r*stride:][:k]

		if r+1 == m {
			for i, v := range first {
				run[tileRows*i], run[tileRows*i+1] = v, 0
			}

			continue
		}

		second := a[(r+1)*stride:][:k]
		for i, v := range first {
			run[tileRows*i], run[tileRows*i+1] = v, second[i]
		}
	}
}

// tiles multiplies the woven rows with one run of columns, and adds the m by n
// numbers of the result to out.
func tiles(rows, columns []float32, m, n int, out []float32, stride int) {
	k := len(columns) / tileColumns

	for r := 0; r < m; r += tileRows {
		sum := tile(rows[r*k:][:tileRows*k], columns)

		for y := range min(tileRows, m-r) {
			line := out[(r+y)*stride:][:n]
			for x := range line {
				line[x] += sum[y*tileColumns+x]
			}
		}
	}
}

// tile is the product of one run of woven rows with one run of columns.
//
// It is the innermost loop of the model. The eight sums are separate
// variables, because the compiler keeps those in registers, and the two
// slices shrink as it goes, because that lets it drop every bounds check.
func tile(a, b []float32) [tileSize]float32 {
	var s0, s1, s2, s3, s4, s5, s6, s7 float32

	for len(a) >= tileRows && len(b) >= tileColumns {
		x, y := a[0], a[1]
		b0, b1, b2, b3 := b[0], b[1], b[2], b[3]

		s0 += x * b0
		s1 += x * b1
		s2 += x * b2
		s3 += x * b3
		s4 += y * b0
		s5 += y * b1
		s6 += y * b2
		s7 += y * b3

		a, b = a[tileRows:], b[tileColumns:]
	}

	return [tileSize]float32{s0, s1, s2, s3, s4, s5, s6, s7}
}

// engine runs the loops of a model on a number of goroutines.
type engine struct {
	workers int
}

// parallel splits the numbers from 0 to n over the workers. Each gets one
// stretch of them.
func (e engine) parallel(n int, work func(lo, hi int)) {
	workers := min(e.workers, n)
	if workers <= 1 {
		work(0, n)

		return
	}

	var wait sync.WaitGroup
	for i := range workers {
		wait.Go(func() { work(i*n/workers, (i+1)*n/workers) })
	}

	wait.Wait()
}

// grain is the least numbers worth a goroutine of its own.
const grain = 4096

// each splits a loop over n numbers over the workers, and keeps a short one
// on the caller's goroutine.
func (e engine) each(n int, work func(lo, hi int)) {
	if n < 2*grain {
		work(0, n)

		return
	}

	e.parallel(n, work)
}

// erf is the error function, which the models use as their activation.
func erf(v float32) float32 { return float32(math.Erf(float64(v))) }
