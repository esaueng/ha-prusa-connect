package modelview_test

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"testing"
	"testing/synctest"
	"time"

	"github.com/prusa3d/prusa-connect/sdk/fileapi"
	"github.com/prusa3d/prusa-connect/sdk/storageapi"
	"github.com/prusa3d/prusa-connect/sdk/wirerpc"
)

// storage is a host that holds one file. It answers every handle, but under
// the handle "stuck" it sends no more than the start of the file.
type storage struct {
	storageapi.Files

	held []byte
}

func (s storage) Stat(context.Context, storageapi.StatParams) (storageapi.FileInfo, error) {
	return storageapi.FileInfo{Name: "part", Size: int64(len(s.held))}, nil
}

func (s storage) Fetch(ctx context.Context, asked storageapi.FetchParams, to io.Writer) (storageapi.Fetched, error) {
	if asked.Handle == "stuck" && asked.Length > 64 {
		<-ctx.Done()

		return storageapi.Fetched{}, ctx.Err()
	}

	sent, err := to.Write(s.held[asked.Offset:min(int64(len(s.held)), asked.Offset+int64(asked.Length))])

	return storageapi.Fetched{Size: int64(len(s.held)), Length: sent}, err
}

type duplex struct {
	io.Reader
	io.Writer
}

// client is the module's side of a session with files.
func client(t *testing.T, files storageapi.Files) *storageapi.Client {
	t.Helper()

	hostReads, moduleWrites := io.Pipe()
	moduleReads, hostWrites := io.Pipe()

	host, err := wirerpc.NewConn(duplex{hostReads, hostWrites},
		wirerpc.Options{Role: wirerpc.RoleHost, Methods: storageapi.Handlers(files)})
	if err != nil {
		t.Fatal(err)
	}

	module, err := wirerpc.NewConn(duplex{moduleReads, moduleWrites}, wirerpc.Options{Role: wirerpc.RoleChild})
	if err != nil {
		t.Fatal(err)
	}

	ctx, cancel := context.WithCancel(context.Background())

	go func() { _ = host.Serve(ctx) }()
	go func() { _ = module.Serve(ctx) }()

	t.Cleanup(func() {
		cancel()

		for _, end := range []io.Closer{hostReads, hostWrites, moduleReads, moduleWrites} {
			_ = end.Close()
		}
	})

	return storageapi.NewClient(module)
}

// A session lives for as long as the module runs, so a storage that does not
// answer would hold the one place to read STEP files until a restart.
func TestAStorageThatDoesNotAnswerHoldsNoTurn(t *testing.T) {
	t.Parallel()

	file, unread := os.ReadFile("../../ui/src/views/prepare-panel/testdata/block-and-peg-inch.step")
	if unread != nil {
		t.Fatal(unread)
	}

	synctest.Test(t, func(t *testing.T) {
		answer := stepReader(t).Serve(client(t, storage{held: file}))
		ask := func(handle string) (any, error) {
			asked, unwritten := json.Marshal(fileapi.Params{Handle: handle, Name: "part.step", Size: int64(len(file))})
			if unwritten != nil {
				t.Fatal(unwritten)
			}

			return answer(t.Context(), wirerpc.Call{Method: fileapi.MethodAnalyze, Params: asked})
		}

		started := time.Now()

		_, err := ask("stuck")
		if !errors.Is(err, context.DeadlineExceeded) {
			t.Errorf("the answer is %v, want %v", err, context.DeadlineExceeded)
		}

		// The host waits 20 seconds and keeps what it is told in that time.
		if took := time.Since(started); took <= 20*time.Second || took > 25*time.Second {
			t.Errorf("the call ended after %v, want just over 20 s", took)
		}

		answered, err := ask("whole")
		if err != nil {
			t.Fatalf("the next file is not read: %v", err)
		}

		if described, ok := answered.(fileapi.Analysis); !ok || len(described.Thumbnails) != 1 {
			t.Errorf("the next file has no picture: %v", answered)
		}
	})
}
