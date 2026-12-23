package wirerpc

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/rand/v2"
	"os"
	"runtime"
	"slices"
	"testing"

	"github.com/prusa3d/prusa-connect/sdk/wire"
)

// rawPeer is the child's end of a channel to a host, driven frame by frame. It
// sends what a session's own writer never sends.
type rawPeer struct {
	t       *testing.T
	host    *Conn
	stopped chan error
	reader  *wire.Reader
	writer  *wire.Writer
}

func newRawPeer(t *testing.T) *rawPeer {
	t.Helper()

	hostReads, childWrites, err := os.Pipe()
	if err != nil {
		t.Fatalf("open a pipe: %v", err)
	}

	childReads, hostWrites, err := os.Pipe()
	if err != nil {
		t.Fatalf("open a pipe: %v", err)
	}

	host, err := NewConn(duplexPipe{reader: hostReads, writer: hostWrites}, Options{
		Role: RoleHost,
		Methods: Methods{
			// It reads until the stream ends, so a stream the peer resets has a
			// handler running on it.
			"blob.read": func(_ context.Context, call Call) (any, error) {
				_, copied := io.Copy(io.Discard, call.Stream)

				return struct{}{}, copied
			},
		},
	})
	if err != nil {
		t.Fatalf("build the host session: %v", err)
	}

	peer := &rawPeer{
		t: t, host: host, stopped: make(chan error, 1),
		reader: wire.NewReader(childReads, 0), writer: wire.NewWriter(childWrites, 0),
	}

	go func() {
		peer.stopped <- host.Serve(t.Context())
		// The peer's next read or write then fails, where it would wait.
		_ = host.Close()
	}()

	t.Cleanup(func() {
		_ = host.Close()
		_ = childWrites.Close()
		_ = childReads.Close()
	})

	return peer
}

// fail ends the test with the reason the host stopped for, if it did.
func (p *rawPeer) fail(doing string, err error) {
	p.t.Helper()

	select {
	case ended := <-p.stopped:
		p.t.Fatalf("%s: the host stopped the session: %v", doing, ended)
	default:
		p.t.Fatalf("%s: %v", doing, err)
	}
}

func (p *rawPeer) send(frames ...wire.Frame) {
	p.t.Helper()

	for _, frame := range frames {
		if err := p.writer.Write(frame); err != nil {
			p.fail(fmt.Sprintf("send a %s frame on stream %d", frame.Kind, frame.Stream), err)
		}
	}
}

// call is the control frame that calls a method.
func (p *rawPeer) call(id wire.StreamID, method Method) wire.Frame {
	p.t.Helper()

	object, err := encodeRequest(method, nil, json.RawMessage("1"))
	if err != nil {
		p.t.Fatalf("encode the call of %s: %v", method, err)
	}

	return wire.Control(id, object)
}

// read reads frames up to the first of one kind on one stream.
func (p *rawPeer) read(id wire.StreamID, kind wire.Kind) {
	p.t.Helper()

	for {
		frame, err := p.reader.Next()
		if err != nil {
			p.fail(fmt.Sprintf("read a %s frame on stream %d", kind, id), err)
		}

		if frame.Stream == id && frame.Kind == kind {
			return
		}
	}
}

// alive fails the test when the host has stopped the session. The host reads
// the ping after every earlier frame, so its answer says that it took them all.
func (p *rawPeer) alive(id wire.StreamID) {
	p.t.Helper()

	p.send(p.call(id, MethodPing))
	p.read(id, wire.KindControl)
}

// open reports whether the host still holds a stream.
func (p *rawPeer) open(id wire.StreamID) bool {
	p.host.mu.Lock()
	defer p.host.mu.Unlock()

	_, held := p.host.streams[id]

	return held
}

// TestALateFrameOnAFinishedStreamIsIgnored holds the reading half of the rule
// that an id opens one stream. A peer can have sent a frame before it read how
// the stream ended. The session goes on, and the stream does not come back.
func TestALateFrameOnAFinishedStreamIsIgnored(t *testing.T) {
	t.Parallel()

	const stream = 2

	finishes := map[string]func(*rawPeer){
		"after a reset": func(p *rawPeer) {
			p.send(p.call(stream, "blob.read"), wire.Reset(stream, "the peer gave up"))
		},
		"after both ends": func(p *rawPeer) {
			p.send(p.call(stream, "blob.read"), wire.End(stream))
			p.read(stream, wire.KindEnd)

			// The host sends its end and then releases the stream.
			for p.open(stream) {
				runtime.Gosched()
			}
		},
	}

	late := map[string]wire.Frame{
		"data":   wire.Data(stream, []byte("late")),
		"end":    wire.End(stream),
		"reset":  wire.Reset(stream, "late"),
		"credit": wire.Credit(stream, 1),
	}

	for finish, finished := range finishes {
		for kind, frame := range late {
			t.Run(finish+"/"+kind, func(t *testing.T) {
				t.Parallel()

				peer := newRawPeer(t)
				finished(peer)
				peer.send(frame)
				peer.alive(stream + 2)

				if peer.open(stream) {
					t.Error("the late frame opened the finished stream again")
				}
			})
		}
	}
}

// TestALateFrameOnAForgottenStreamKeepsTheSession covers a peer that leaves a
// gap after every id. The host then forgets the ids of its oldest streams, and
// a frame that was late for one of them must not stop the session.
func TestALateFrameOnAForgottenStreamKeepsTheSession(t *testing.T) {
	t.Parallel()

	const (
		stream = 2
		step   = 4
	)

	for kind, frame := range map[string]wire.Frame{
		"data":  wire.Data(stream, []byte("late")),
		"end":   wire.End(stream),
		"reset": wire.Reset(stream, "late"),
	} {
		t.Run(kind, func(t *testing.T) {
			t.Parallel()

			peer := newRawPeer(t)
			peer.send(peer.call(stream, "blob.read"), wire.Reset(stream, "the peer gave up"))

			next := wire.StreamID(stream + step)
			for range maxIDRuns {
				peer.send(wire.Credit(next, 1))
				next += step
			}

			peer.alive(next)

			peer.host.mu.Lock()
			known := peer.host.opened.has(stream)
			peer.host.mu.Unlock()

			if known {
				t.Fatalf("the host still knows stream %d, so this covers nothing", stream)
			}

			peer.send(frame)
			peer.alive(next + step)

			// An id above the forgotten ones is refused as before.
			peer.send(wire.Data(next+step+2, []byte("new")))

			if ended := <-peer.stopped; !errors.Is(ended, ErrStreamOpening) {
				t.Errorf("the session stopped with %v, and a new stream opened with data is %v",
					ended, ErrStreamOpening)
			}
		})
	}
}

// TestStreamsThePeerOpensOutOfOrderKeepTheirCredit covers a peer that uses its
// ids in another order than their own. Two goroutines of one peer do that, and
// so does a peer that starts far ahead. The credit that opens a stream must
// arrive, or the handler on it waits for ever to write.
func TestStreamsThePeerOpensOutOfOrderKeepTheirCredit(t *testing.T) {
	t.Parallel()

	const granted = 7

	peer := newRawPeer(t)
	order := []wire.StreamID{1 << 20, 6, 2, 4, 1<<32 - 2}

	for _, id := range order {
		peer.send(wire.Credit(id, granted))
	}

	peer.alive(8)

	for _, id := range order {
		peer.host.mu.Lock()
		stream, held := peer.host.streams[id]
		peer.host.mu.Unlock()

		if !held {
			t.Errorf("the credit on stream %d opened nothing", id)

			continue
		}

		if credit := stream.Credit(); credit != granted {
			t.Errorf("stream %d holds %d bytes of credit, and the peer granted %d", id, credit, granted)
		}
	}
}

// TestAnUnusedIDBelowTheNewestStillOpensWithACall keeps the refusal exact. An
// id the peer passed over has no finished stream, so data on it breaks the
// protocol as it does on any new id.
func TestAnUnusedIDBelowTheNewestStillOpensWithACall(t *testing.T) {
	t.Parallel()

	peer := newRawPeer(t)
	peer.send(wire.Credit(4, 1), wire.Data(2, []byte("hello")))

	if ended := <-peer.stopped; !errors.Is(ended, ErrStreamOpening) {
		t.Errorf("the session stopped with %v, and a stream opened with data is %v", ended, ErrStreamOpening)
	}
}

// TestTheUsedIDsMatchASet compares the runs with a plain set, for ids that
// arrive a little out of order as a real peer sends them.
func TestTheUsedIDsMatchASet(t *testing.T) {
	t.Parallel()

	const (
		count = 4000
		near  = 40
	)

	for _, first := range []uint64{1, 2} {
		random := rand.New(rand.NewPCG(first, count))

		ids := make([]wire.StreamID, count)
		for at := range ids {
			ids[at] = wire.StreamID(first + 2*uint64(at))
		}

		sent := slices.Clone(ids)
		for at := range sent {
			with := min(at+random.IntN(near), count-1)
			sent[at], sent[with] = sent[with], sent[at]
		}

		var used usedIDs

		want := map[wire.StreamID]bool{}

		for at, id := range sent {
			used.add(id)
			want[id] = true

			for _, probe := range ids[max(0, at-near):min(count, at+near)] {
				if used.has(probe) != want[probe] {
					t.Fatalf("after id %d the set says %v for id %d, want %v",
						id, used.has(probe), probe, want[probe])
				}
			}
		}

		if len(used.runs) != 1 {
			t.Errorf("every id is used and the set holds %d runs, want one", len(used.runs))
		}
	}
}

// TestTheUsedIDsStayBoundedAndNeverClaimAnUnusedID covers a peer that leaves
// a gap after every id. The set forgets ids then. It must not call an unused
// one used, because the first frame of a new stream would be dropped.
func TestTheUsedIDsStayBoundedAndNeverClaimAnUnusedID(t *testing.T) {
	t.Parallel()

	const step = 4

	var used usedIDs

	for id := wire.StreamID(2); id < step*3*maxIDRuns; id += step {
		used.add(id)

		if !used.has(id) {
			t.Fatalf("id %d was used and the set says it was not", id)
		}

		if len(used.runs) > maxIDRuns {
			t.Fatalf("the set holds %d runs after id %d, over its bound of %d", len(used.runs), id, maxIDRuns)
		}

		for unused := id + 2; unused > 2 && unused+20*step > id; unused -= step {
			if used.has(unused) {
				t.Fatalf("id %d was never used and the set says it was", unused)
			}
		}
	}
}
