package remus_test

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"io"
	"log/slog"
	"math"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/prusa3d/server-slicing/internal/remus"
)

const (
	wasmPath = "../../ui/vendor/remus-wasm-io/remus_wasm_io_bg.wasm"
	samples  = "../../ui/src/views/prepare-panel/testdata"
	release  = "1.2.3"
	patience = time.Minute
)

// fine is what a picture asks for.
var fine = remus.Fineness{Distance: 0.025, Angle: 0.17} //nolint:gochecknoglobals // a fixed value.

// kept is the folder the tests share, because compiling takes seconds.
var kept string //nolint:gochecknoglobals // set once, before the tests run.

func TestMain(m *testing.M) {
	os.Exit(func() int {
		dir, err := os.MkdirTemp("", "step-reader-")
		if err != nil {
			panic(err)
		}

		defer func() { _ = os.RemoveAll(dir) }() // a leftover is harmless

		kept = dir

		return m.Run()
	}())
}

func wasm(t *testing.T) []byte {
	t.Helper()

	held, err := os.ReadFile(wasmPath)
	if err != nil {
		t.Fatal(err)
	}

	return held
}

func reader(t *testing.T) *remus.Reader {
	t.Helper()

	made := remus.New(wasm(t), patience, slog.New(slog.DiscardHandler))
	made.KeepIn(kept, release)

	return made
}

func sample(t *testing.T, name string) []byte {
	t.Helper()

	held, err := os.ReadFile(filepath.Join(samples, name))
	if err != nil {
		t.Fatal(err)
	}

	return held
}

func read(ctx context.Context, from *remus.Reader, file []byte, how remus.Fineness) (remus.Mesh, error) {
	return from.Read(ctx, bytes.NewReader(file), int64(len(file)), how)
}

// sizeOf is the length of the mesh along each axis.
func sizeOf(t *testing.T, stl []byte) [3]float64 {
	t.Helper()

	low, high := [3]float64{1e9, 1e9, 1e9}, [3]float64{-1e9, -1e9, -1e9}
	count := int(binary.LittleEndian.Uint32(stl[80:]))

	if len(stl) != 84+50*count {
		t.Fatalf("the STL has %d bytes for %d triangles", len(stl), count)
	}

	for one := range count {
		for at := range 9 {
			value := float64(math.Float32frombits(binary.LittleEndian.Uint32(stl[84+50*one+12+4*at:])))
			low[at%3], high[at%3] = min(low[at%3], value), max(high[at%3], value)
		}
	}

	return [3]float64{high[0] - low[0], high[1] - low[1], high[2] - low[2]}
}

func TestTheSolidsOfASTEPFileAreMeshed(t *testing.T) {
	t.Parallel()

	from := reader(t)

	for name, want := range map[string]struct {
		bodies int
		size   [3]float64
	}{
		// In inches, 1.625 × 0.5 × 0.5.
		"block-and-peg-inch.step": {2, [3]float64{41.275, 12.7, 12.7}},
		// The same two bodies twice, 2 inches apart, as an assembly places them.
		"mapped-pair-inch.step":               {4, [3]float64{41.275, 63.5, 12.7}},
		"nist-ftc-11-ap203.stp":               {1, [3]float64{63, 63, 3}},
		"ball.step":                           {1, [3]float64{200, 200, 200}},
		"complex_rational_half_cylinder.step": {1, [3]float64{4, 2, 3}},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			mesh, err := read(t.Context(), from, sample(t, name), fine)
			if err != nil {
				t.Fatal(err)
			}

			if mesh.Bodies != want.bodies {
				t.Errorf("the file has %d bodies, want %d", mesh.Bodies, want.bodies)
			}

			got := sizeOf(t, mesh.STL)
			for axis := range got {
				// The mesh lies inside the surface, by the distance asked for at most.
				if got[axis] > want.size[axis]+0.001 || got[axis] < want.size[axis]-2*fine.Distance-0.001 {
					t.Errorf("the size is %v, want %v", got, want.size)
				}
			}
		})
	}
}

func TestAFileThatCannotBeMeshedIsRefused(t *testing.T) {
	t.Parallel()

	from := reader(t)

	for name, held := range map[string]struct {
		file []byte
		want error
		says string
	}{
		"no solid":              {sample(t, "no-solid.step"), remus.ErrNoSolid, ""},
		"damaged":               {[]byte("ISO-10303-21;\nHEADER;\nnot STEP"), remus.ErrRefused, "parse error"},
		"another format":        {[]byte("solid part\nendsolid part\n"), remus.ErrNotSTEP, ""},
		"empty":                 {nil, remus.ErrNotSTEP, ""},
		"an entity that is not": {bytes.ReplaceAll(sample(t, "ball.step"), []byte("SPHERICAL_SURFACE"), []byte("SOME_SURFACE")), remus.ErrRefused, ""},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			_, err := read(t.Context(), from, held.file, fine)
			if !errors.Is(err, held.want) || !strings.Contains(err.Error(), held.says) {
				t.Errorf("the answer is %v, want %v with %q", err, held.want, held.says)
			}
		})
	}
}

// unread is a file nobody may read.
type unread struct{ t *testing.T }

func (u unread) ReadAt([]byte, int64) (int, error) {
	u.t.Error("the file was read")

	return 0, io.EOF
}

func TestAFilePastTheLimitIsNotRead(t *testing.T) {
	t.Parallel()

	_, err := reader(t).Read(t.Context(), unread{t}, remus.MaxBytes+1, fine)
	if !errors.Is(err, remus.ErrTooLarge) {
		t.Errorf("the answer is %v, want %v", err, remus.ErrTooLarge)
	}
}

// A mesh this fine has millions of triangles. It either comes to more than are
// taken or needs more memory than a read may hold.
func TestAMeshPastTheLimitIsRefused(t *testing.T) {
	t.Parallel()

	from := reader(t)

	_, err := read(t.Context(), from, sample(t, "ball.step"), remus.Fineness{Distance: 0.0004, Angle: 1})
	if !errors.Is(err, remus.ErrTooLarge) && !errors.Is(err, remus.ErrRefused) {
		t.Errorf("the answer is %v, want a refusal", err)
	}

	if _, err = read(t.Context(), from, sample(t, "ball.step"), fine); err != nil {
		t.Errorf("the next file is not read: %v", err)
	}
}

// A file that takes too long ends, and the next one gets its turn.
func TestAReadEndsWhenItsTimeIsUp(t *testing.T) {
	t.Parallel()

	from := remus.New(wasm(t), time.Millisecond, slog.New(slog.DiscardHandler))
	from.KeepIn(kept, release)

	for range 2 {
		_, err := read(t.Context(), from, sample(t, "large-ball.step"), fine)
		if !errors.Is(err, context.DeadlineExceeded) {
			t.Fatalf("the answer is %v, want %v", err, context.DeadlineExceeded)
		}
	}
}

// slow is a file whose second read waits, which holds the turn of its reader.
type slow struct {
	*bytes.Reader

	reached chan<- struct{}
	release <-chan struct{}
	mu      sync.Mutex
	reads   int
}

func (s *slow) ReadAt(into []byte, from int64) (int, error) {
	s.mu.Lock()
	s.reads++
	second := s.reads == 2
	s.mu.Unlock()

	if second {
		s.reached <- struct{}{}
		<-s.release
	}

	return s.Reader.ReadAt(into, from)
}

func TestOneFileIsReadAtATime(t *testing.T) {
	t.Parallel()

	from := reader(t)
	file := sample(t, "block-and-peg-inch.step")
	reached, release := make(chan struct{}), make(chan struct{})
	first := make(chan error, 1)

	go func() {
		_, err := from.Read(t.Context(), &slow{Reader: bytes.NewReader(file), reached: reached, release: release},
			int64(len(file)), fine)
		first <- err
	}()

	<-reached

	ctx, cancel := context.WithCancel(t.Context())
	cancel()

	if _, err := read(ctx, from, file, fine); !errors.Is(err, context.Canceled) {
		t.Errorf("the answer is %v while another file is read, want the wait to end", err)
	}

	close(release)

	if err := <-first; err != nil {
		t.Errorf("the first file is not read: %v", err)
	}

	if _, err := read(t.Context(), from, file, fine); err != nil {
		t.Errorf("the next file is not read: %v", err)
	}
}

// copies is the files the compiled reader is kept in.
func copies(t *testing.T, dir string) []string {
	t.Helper()

	var out []string

	err := filepath.WalkDir(dir, func(path string, entry os.DirEntry, err error) error {
		if err == nil && !entry.IsDir() {
			out = append(out, path)
		}

		return err
	})
	if err != nil {
		t.Fatal(err)
	}

	return out
}

// Compiling takes seconds, so the result is kept. A copy that is damaged or
// cannot be written costs that time and no picture.
func TestTheCompiledReaderIsKept(t *testing.T) {
	t.Parallel()

	if testing.Short() {
		t.Skip("it compiles the STEP reader several times")
	}

	dir := t.TempDir()
	file := sample(t, "block-and-peg-inch.step")

	old := filepath.Join(dir, "1.2.2")
	if err := os.MkdirAll(old, 0o700); err != nil {
		t.Fatal(err)
	}

	from := remus.New(wasm(t), patience, slog.New(slog.DiscardHandler))
	from.KeepIn(dir, release)

	if _, err := os.Stat(old); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("the copy of another release is still there: %v", err)
	}

	if _, err := read(t.Context(), from, file, fine); err != nil {
		t.Fatal(err)
	}

	held := copies(t, filepath.Join(dir, release))
	if len(held) != 1 {
		t.Fatalf("the kept files are %v, want one", held)
	}

	whole, err := os.ReadFile(held[0])
	if err != nil {
		t.Fatal(err)
	}

	for name, damaged := range map[string][]byte{"cut short": whole[:len(whole)/2], "changed": changed(whole)} {
		if err = os.WriteFile(held[0], damaged, 0o600); err != nil {
			t.Fatal(err)
		}

		if _, err = read(t.Context(), from, file, fine); err != nil {
			t.Errorf("a kept copy that is %s stops the reader: %v", name, err)
		}

		if left := copies(t, dir); len(left) != 0 {
			t.Errorf("the copy that is %s is still there: %v", name, left)
		}

		// The next read keeps a new one.
		if _, err = read(t.Context(), from, file, fine); err != nil || len(copies(t, dir)) != 1 {
			t.Errorf("no copy is kept after the one that was %s: %v", name, err)
		}
	}
}

// changed is held with a few bytes in its middle turned over.
func changed(held []byte) []byte {
	out := bytes.Clone(held)
	for at := range 64 {
		out[len(out)/2+at] ^= 0xff
	}

	return out
}

// A file stands where the folder should be.
func TestAFolderThatCannotBeWrittenStopsNothing(t *testing.T) {
	t.Parallel()

	dir := filepath.Join(t.TempDir(), "taken")
	if err := os.WriteFile(dir, nil, 0o600); err != nil {
		t.Fatal(err)
	}

	from := remus.New(wasm(t), patience, slog.New(slog.DiscardHandler))
	from.KeepIn(dir, release)

	if _, err := read(t.Context(), from, sample(t, "block-and-peg-inch.step"), fine); err != nil {
		t.Errorf("the file is not read: %v", err)
	}
}
