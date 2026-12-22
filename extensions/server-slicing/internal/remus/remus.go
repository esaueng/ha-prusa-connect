// Package remus turns a STEP file into triangles in this process, with the
// copy of Remus the Slicing page reads STEP files with.
//
// A STEP file holds exact surfaces, and drawing them takes a B-rep kernel.
// Remus is one, compiled to WebAssembly (ui/vendor/remus-wasm-io). wazero runs
// it here, so a picture needs no installed slicer, and the page and the server
// read the same files.
//
// The file comes from whoever uploaded it. WebAssembly reaches no memory, file
// or network but what this package hands it. One read runs at a time, with
// bounded time and memory, and all of its memory is given back at its end.
package remus

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"regexp"
	"runtime/debug"
	"strings"
	"sync/atomic"
	"time"

	"github.com/tetratelabs/wazero"
	"github.com/tetratelabs/wazero/api"
)

const (
	// MaxBytes is the longest STEP file that is read, the limit of the plate
	// (MAX_MODEL_BYTES in ui/src/views/prepare-panel/import-limits.ts).
	MaxBytes = 20 << 20
	// MaxTriangles is the most triangles one file may give.
	MaxTriangles = 1_000_000
	// pages is the memory one read may hold, 256 MiB in pages of 64 KiB. A
	// file of MaxBytes takes about 80 MiB.
	pages = 256 << 20 >> 16
	// stlHeader is what a binary STL starts with, the count of its triangles
	// last, and stlTriangle the length of each.
	stlHeader   = 84
	stlTriangle = 50
)

// signature opens every STEP file (ISO 10303-21).
const signature = "ISO-10303-21;"

var (
	// ErrNotSTEP reports a file that does not start as a STEP file does.
	ErrNotSTEP = errors.New("the file is not a STEP file")
	// ErrNoSolid reports a STEP file with no solid body, such as one that
	// holds surfaces alone.
	ErrNoSolid = errors.New("the STEP file holds no solid body")
	// ErrRefused reports a STEP file Remus cannot read exactly.
	ErrRefused = errors.New("the STEP file was refused")
	// ErrTooLarge reports a file over MaxBytes or a mesh over MaxTriangles.
	ErrTooLarge = errors.New("the STEP file is too large")
)

// Fineness is how closely the triangles follow the exact surfaces.
type Fineness struct {
	// Distance is the largest distance between the two, in millimetres.
	Distance float64
	// Angle is the largest turn from one triangle of a curve to the next, in
	// radians.
	Angle float64
}

// Mesh is every solid of one STEP file, each where its assembly places it.
type Mesh struct {
	// STL is the triangles as one binary STL, in millimetres.
	STL []byte
	// Bodies is how many solids they are.
	Bodies int
	// Until is when the time of the file is over. What is done with the mesh
	// belongs to that time too.
	Until time.Time
}

// Reader reads STEP files, one at a time.
type Reader struct {
	wasm []byte
	// patience is how long one file may take once its turn has come and Remus
	// is ready.
	patience time.Duration
	log      *slog.Logger
	turn     chan struct{}
	// kept is the folder of the compiled WebAssembly, nil before KeepIn.
	kept atomic.Pointer[string]
}

// New is a reader that runs wasm, the WebAssembly of Remus.
func New(wasm []byte, patience time.Duration, log *slog.Logger) *Reader {
	return &Reader{wasm: wasm, patience: patience, log: log, turn: make(chan struct{}, 1)}
}

// KeepIn names the folder the compiled WebAssembly is kept in. Compiling takes
// seconds and about 250 MiB, and reading what is kept a small part of that.
// Each release of the module has a folder of its own under dir, and those of
// other releases are removed.
func (r *Reader) KeepIn(dir, release string) {
	entries, err := os.ReadDir(dir)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		r.log.Warn("the folder of the STEP reader cannot be read", "error", err)
	}

	for _, entry := range entries {
		if entry.Name() != release {
			_ = os.RemoveAll(filepath.Join(dir, entry.Name())) // only disk room; nothing reads it again
		}
	}

	own := filepath.Join(dir, release)
	r.kept.Store(&own)
}

// Read meshes the solids of the STEP file in file, which is size bytes long.
//
// The wait for a turn and the first compile are bounded by ctx alone. A caller
// that has its own limit then sees them as time that ran out, which says
// nothing about the file. A read of file is not ended here, so file needs a
// limit of its own.
func (r *Reader) Read(ctx context.Context, file io.ReaderAt, size int64, fine Fineness) (Mesh, error) {
	if size > MaxBytes {
		return Mesh{}, fmt.Errorf("%w: it has %d bytes, and at most %d are read", ErrTooLarge, size, MaxBytes)
	}

	if err := startsAsSTEP(file); err != nil {
		return Mesh{}, err
	}

	select {
	case r.turn <- struct{}{}:
		defer func() { <-r.turn }()
	case <-ctx.Done():
		return Mesh{}, fmt.Errorf("wait for the STEP reader: %w", ctx.Err())
	}

	// Go would keep the memory for minutes, 250 MiB of it after a compile. A
	// slicer may start at any time, and on a small computer it needs that.
	defer debug.FreeOSMemory()

	engine, err := r.start(ctx)
	if err != nil {
		return Mesh{}, err
	}

	defer engine.close(ctx)

	until := time.Now().Add(r.patience)

	ctx, cancel := context.WithDeadline(ctx, until)
	defer cancel()

	mesh, err := engine.mesh(ctx, file, size, fine)
	mesh.Until = until

	return mesh, err
}

// startsAsSTEP reads the start of the file, so that another file costs no
// start of Remus.
func startsAsSTEP(file io.ReaderAt) error {
	const start = 64

	head := make([]byte, start)

	read, err := file.ReadAt(head, 0)
	if err != nil && !errors.Is(err, io.EOF) {
		return fmt.Errorf("read the start of the file: %w", err)
	}

	if !bytes.HasPrefix(bytes.TrimLeft(head[:read], " \t\r\n\ufeff"), []byte(signature)) {
		return ErrNotSTEP
	}

	return nil
}

// start makes Remus ready. A compile goes on when the caller stops waiting,
// because what it keeps serves the next one.
func (r *Reader) start(ctx context.Context) (*engine, error) {
	ctx = context.WithoutCancel(ctx)

	if dir := r.kept.Load(); dir != nil {
		started, err := newEngine(ctx, r.wasm, *dir)
		if err == nil {
			return started, nil
		}

		// A damaged copy, a full disk or a folder that cannot be written.
		r.log.WarnContext(ctx, "the STEP reader compiles again, because its kept copy is of no use", "error", err)

		_ = os.RemoveAll(*dir) // the next read writes it again
	}

	return newEngine(ctx, r.wasm, "")
}

// engine is Remus, compiled and ready for one file.
type engine struct {
	runtime  wazero.Runtime
	compiled wazero.CompiledModule
	cache    wazero.CompilationCache
	// said is the last error Remus reported, in its own words.
	said string
}

func newEngine(ctx context.Context, wasm []byte, dir string) (*engine, error) {
	// wazero compiles for this processor, or interprets where it cannot.
	config := wazero.NewRuntimeConfig().WithCloseOnContextDone(true).WithMemoryLimitPages(pages)
	made := &engine{}

	if dir != "" {
		cache, err := wazero.NewCompilationCacheWithDir(dir)
		if err != nil {
			return nil, fmt.Errorf("open the folder of the STEP reader: %w", err)
		}

		made.cache = cache
		config = config.WithCompilationCache(cache)
	}

	made.runtime = wazero.NewRuntimeWithConfig(ctx, config)

	err := made.load(ctx, wasm)
	if err != nil {
		made.close(ctx)

		return nil, err
	}

	return made, nil
}

func (e *engine) load(ctx context.Context, wasm []byte) error {
	compiled, err := e.runtime.CompileModule(ctx, wasm)
	if err != nil {
		return fmt.Errorf("compile the STEP reader: %w", err)
	}

	e.compiled = compiled

	return e.serveImports(ctx)
}

// close gives back everything the engine holds. The context may have ended.
func (e *engine) close(ctx context.Context) {
	ctx = context.WithoutCancel(ctx)

	_ = e.runtime.Close(ctx) // it holds memory alone, and nothing is left to do about it

	if e.cache != nil {
		_ = e.cache.Close(ctx) // the same
	}
}

// hashed is the end wasm-bindgen gives the name of an import. It changes with
// the version of wasm-bindgen.
var hashed = regexp.MustCompile(`_[0-9a-f]{16}$`)

// serveImports gives Remus the functions it asks of its host. They are the
// ones the glue file beside the WebAssembly defines for a browser.
func (e *engine) serveImports(ctx context.Context) error {
	hosts := map[string]wazero.HostModuleBuilder{}

	for _, needed := range e.compiled.ImportedFunctions() {
		module, name, _ := needed.Import()

		var serve api.GoModuleFunc

		switch hashed.ReplaceAllString(name, "") {
		case "__wbg_Error":
			serve = e.newError
		case "__wbg___wbindgen_throw":
			serve = e.throw
		case "__wbg_getRandomValues":
			serve = randomValues
		case "__wbindgen_init_externref_table":
			// It puts JavaScript's own values, such as null, into a table. The
			// functions called here take and give none of them.
			serve = func(context.Context, api.Module, []uint64) {}
		default:
			return fmt.Errorf("the STEP reader asks its host for %s, which this module does not serve", name)
		}

		if hosts[module] == nil {
			hosts[module] = e.runtime.NewHostModuleBuilder(module)
		}

		hosts[module].NewFunctionBuilder().
			WithGoModuleFunction(serve, needed.ParamTypes(), needed.ResultTypes()).Export(name)
	}

	for _, host := range hosts {
		if _, err := host.Instantiate(ctx); err != nil {
			return fmt.Errorf("serve the STEP reader: %w", err)
		}
	}

	return nil
}

// newError is `new Error(text)`. The text is what matters here, and the value
// Remus gets is a handle it only passes on.
func (e *engine) newError(_ context.Context, module api.Module, stack []uint64) {
	e.said = textAt(module, stack[0], stack[1])
	stack[0] = 1
}

// throw is `throw new Error(text)`, which ends the call.
func (e *engine) throw(_ context.Context, module api.Module, stack []uint64) {
	e.said = textAt(module, stack[0], stack[1])

	panic(e.said) // wazero turns it into the error of the call
}

func randomValues(_ context.Context, module api.Module, stack []uint64) {
	if into, ok := module.Memory().Read(api.DecodeU32(stack[0]), api.DecodeU32(stack[1])); ok {
		_, _ = rand.Read(into) // it never fails
	}
}

func textAt(module api.Module, at, length uint64) string {
	text, _ := module.Memory().Read(api.DecodeU32(at), api.DecodeU32(length))

	return strings.ToValidUTF8(string(text), "")
}

// mesh reads one file. The names and the order of the values are those of the
// class RemusIo in the glue file.
func (e *engine) mesh(ctx context.Context, file io.ReaderAt, size int64, fine Fineness) (Mesh, error) {
	module, err := e.runtime.InstantiateModule(ctx, e.compiled,
		wazero.NewModuleConfig().WithName("").WithStartFunctions("__wbindgen_start"))
	if err != nil {
		return Mesh{}, fmt.Errorf("start the STEP reader: %w", err)
	}

	run := &instance{engine: e, module: module}

	made, err := run.call(ctx, "remusio_new")
	if err != nil {
		return Mesh{}, err
	}

	reader := made[0]

	step, err := run.take(ctx, file, size)
	if err != nil {
		return Mesh{}, err
	}

	solids, bodies, err := run.solids(ctx, reader, step)
	if err != nil {
		return Mesh{}, err
	}

	written, err := run.call(ctx, "remusio_exportStl", reader, solids.at, solids.length,
		api.EncodeF64(fine.Distance), 1, api.EncodeF64(fine.Angle))
	if err != nil {
		return Mesh{}, err
	}

	if written[3] != 0 {
		return Mesh{}, e.refused()
	}

	stl, err := run.view(span{written[0], written[1]})
	if err != nil {
		return Mesh{}, err
	}

	if len(stl) < stlHeader+stlTriangle {
		return Mesh{}, ErrNoSolid
	}

	if count := binary.LittleEndian.Uint32(stl[stlHeader-4:]); count > MaxTriangles {
		return Mesh{}, fmt.Errorf(
			"%w: it gives %d triangles, and at most %d are taken", ErrTooLarge, count, MaxTriangles)
	}

	// The memory of the instance ends with it.
	return Mesh{STL: bytes.Clone(stl), Bodies: bodies}, nil
}

// refused is the error Remus reported.
func (e *engine) refused() error { return fmt.Errorf("%w: %s", ErrRefused, e.said) }

// instance is one run of Remus over one file.
type instance struct {
	engine *engine
	module api.Module
}

// span is some bytes in the memory of the instance.
type span struct{ at, length uint64 }

func (i *instance) call(ctx context.Context, name string, args ...uint64) ([]uint64, error) {
	function := i.module.ExportedFunction(name)
	if function == nil {
		return nil, fmt.Errorf("the STEP reader has no function %s", name)
	}

	i.engine.said = ""

	results, err := function.Call(ctx, args...)

	switch {
	case err == nil:
		for at, kind := range function.Definition().ResultTypes() {
			if kind == api.ValueTypeI32 {
				results[at] = uint64(api.DecodeU32(results[at])) // the upper half may hold anything
			}
		}

		return results, nil
	case ctx.Err() != nil:
		return nil, fmt.Errorf("read the STEP file: %w", ctx.Err())
	case i.engine.said != "":
		return nil, i.engine.refused()
	default:
		// Such as a file that needs more memory than a read may hold. The
		// lines after the first are the stack of the WebAssembly.
		reason, _, _ := strings.Cut(err.Error(), "\n")

		return nil, fmt.Errorf("%w: it stopped: %s", ErrRefused, reason)
	}
}

func (i *instance) view(held span) ([]byte, error) {
	seen, ok := i.module.Memory().Read(api.DecodeU32(held.at), api.DecodeU32(held.length))
	if !ok {
		return nil, errors.New("the STEP reader answered with bytes outside its memory")
	}

	return seen, nil
}

// take puts the file into the memory of the instance.
func (i *instance) take(ctx context.Context, file io.ReaderAt, size int64) (span, error) {
	made, err := i.call(ctx, "__wbindgen_malloc", api.EncodeI64(size), 1)
	if err != nil {
		return span{}, err
	}

	step := span{made[0], api.EncodeI64(size)}

	into, err := i.view(step)
	if err != nil {
		return span{}, err
	}

	// A full read at the end of the file may come with io.EOF.
	read, err := file.ReadAt(into, 0)
	if read < len(into) {
		return span{}, fmt.Errorf("read the STEP file: %w", err)
	}

	return step, nil
}

// solids reads the solids of the file, in the form Remus meshes them from,
// and how many they are.
func (i *instance) solids(ctx context.Context, reader uint64, step span) (span, int, error) {
	// The four zeros leave the limits of Remus as they are.
	read, err := i.call(ctx, "remusio_importStepStructure", reader, step.at, step.length, 0, 0, 0, 0)
	if err != nil {
		return span{}, 0, err
	}

	if read[2] != 0 {
		return span{}, 0, i.engine.refused()
	}

	result := read[0]

	report, err := i.call(ctx, "stepimportresult_report", result)
	if err != nil {
		return span{}, 0, err
	}

	text, err := i.view(span{report[0], report[1]})
	if err != nil {
		return span{}, 0, err
	}

	var counted struct {
		Solids int `json:"solidCount"`
	}

	if err = json.Unmarshal(text, &counted); err != nil {
		return span{}, 0, fmt.Errorf("read the report of the STEP reader: %w", err)
	}

	solids, err := i.call(ctx, "stepimportresult_solids", result)
	if err != nil {
		return span{}, 0, err
	}

	if counted.Solids == 0 || solids[1] == 0 {
		return span{}, 0, ErrNoSolid
	}

	return span{solids[0], solids[1]}, counted.Solids, nil
}
