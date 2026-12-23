package wirerpc

import (
	"errors"
	"io"
	"runtime"
	"testing"

	"github.com/prusa3d/prusa-connect/sdk/wire"
)

// closesOnReset is a channel that closes a stream while its reset is written.
// It holds the write until the close has decided whether to send an end.
type closesOnReset struct {
	stream *Stream
	closed chan struct{}
	kinds  []wire.Kind
}

func (c *closesOnReset) Read([]byte) (int, error) { return 0, io.EOF }

func (c *closesOnReset) Write(frame []byte) (int, error) {
	const kindAt = 8

	kind := wire.Kind(frame[kindAt])
	c.kinds = append(c.kinds, kind)

	if kind != wire.KindReset {
		return len(frame), nil
	}

	go func() {
		defer close(c.closed)

		_ = c.stream.Close()
	}()

	for {
		c.stream.mu.Lock()
		decided := c.stream.sentEnd || c.stream.failed != nil
		c.stream.mu.Unlock()

		if decided {
			return len(frame), nil
		}

		runtime.Gosched()
	}
}

// TestNoEndFollowsAReset is the gate on the order inside Reset. A module that
// cancels a write closes the stream from one goroutine and resets it from
// another. A host that reads an end after the reset stops the session.
func TestNoEndFollowsAReset(t *testing.T) {
	t.Parallel()

	channel := &closesOnReset{closed: make(chan struct{})}

	conn, err := NewConn(channel, Options{Role: RoleChild})
	if err != nil {
		t.Fatalf("build the session: %v", err)
	}

	channel.stream, err = conn.Open()
	if err != nil {
		t.Fatalf("open a stream: %v", err)
	}

	if err = channel.stream.Reset("the module gave up"); err != nil {
		t.Fatalf("reset the stream: %v", err)
	}

	<-channel.closed

	if last := channel.kinds[len(channel.kinds)-1]; last != wire.KindReset {
		t.Errorf("the last frame on the stream is a %s, after its reset", last)
	}
}

// sentKinds is a channel that keeps the kind of every frame sent on it.
type sentKinds struct {
	kinds []wire.Kind
}

func (s *sentKinds) Read([]byte) (int, error) { return 0, io.EOF }

func (s *sentKinds) Write(frame []byte) (int, error) {
	const kindAt = 8

	s.kinds = append(s.kinds, wire.Kind(frame[kindAt]))

	return len(frame), nil
}

// TestAFrameDecidedBeforeAResetIsNotSentAfterIt covers a goroutine that passed
// every check of its own and then waited while another one sent the reset. Only
// the moment of sending can refuse its frame.
func TestAFrameDecidedBeforeAResetIsNotSentAfterIt(t *testing.T) {
	t.Parallel()

	const stream = 2

	for kind, frame := range map[string]wire.Frame{
		"end":     wire.End(stream),
		"data":    wire.Data(stream, []byte("late")),
		"credit":  wire.Credit(stream, 1),
		"control": wire.Control(stream, []byte("{}")),
		"reset":   wire.Reset(stream, "again"),
	} {
		t.Run(kind, func(t *testing.T) {
			t.Parallel()

			channel := &sentKinds{}

			conn, err := NewConn(channel, Options{Role: RoleChild})
			if err != nil {
				t.Fatalf("build the session: %v", err)
			}

			opened, err := conn.Open()
			if err != nil {
				t.Fatalf("open a stream: %v", err)
			}

			if err = opened.Reset("the module gave up"); err != nil {
				t.Fatalf("reset the stream: %v", err)
			}

			sent := len(channel.kinds)

			if err = opened.write(frame); !errors.Is(err, ErrStreamClosed) {
				t.Errorf("the late frame answered %v, want %v", err, ErrStreamClosed)
			}

			if len(channel.kinds) != sent {
				t.Errorf("a %s went out after the reset", channel.kinds[sent])
			}
		})
	}
}
