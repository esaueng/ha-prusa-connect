package supervised_test

import (
	"context"
	"io"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/prusa3d/prusa-connect/internal/extension/supervised"
	"github.com/prusa3d/prusa-connect/internal/extension/supervisor"
	"github.com/prusa3d/prusa-connect/internal/kernel/ref"
	"github.com/prusa3d/prusa-connect/sdk/cameraapi"
)

// quietCamera opens a stream that sends nothing. Its read fails once the
// stream is closed, as the read of a cancelled request does.
type quietCamera struct{ cameraapi.Camera }

func (quietCamera) Open(context.Context, cameraapi.Format) (cameraapi.Stream, error) {
	return cameraapi.Stream{
		Body:      &quietBody{ended: make(chan struct{})},
		MediaType: cameraapi.FormatMJPEG.MediaType(),
	}, nil
}

func (quietCamera) Close() error { return nil }

type quietBody struct{ ended chan struct{} }

func (b *quietBody) Read([]byte) (int, error) {
	<-b.ended

	return 0, io.ErrClosedPipe
}

// Close leaves the read it ended the time to report before it returns, which
// is the order a slow device gives.
func (b *quietBody) Close() error {
	close(b.ended)
	time.Sleep(5 * time.Millisecond)

	return nil
}

// A viewer that leaves closes the stream while a read waits on the camera. The
// read then fails, and that is the viewer's doing: a camera must not be taken
// for broken because people stopped watching it.
func TestAStreamClosedUnderAReadIsNoFailureOfTheCamera(t *testing.T) {
	t.Parallel()

	name, err := ref.New(ref.KindCamera, "bed-cam")
	require.NoError(t, err)

	policy := supervisor.DefaultPolicy()
	policy.Breaker = supervisor.DefaultBreakerPolicy()

	running, err := supervisor.New(supervisor.Config[any]{
		Ref:    name,
		Type:   "fake",
		Policy: policy,
		Start: func(context.Context, supervisor.Handle) (any, error) {
			return supervised.Bound{Camera: quietCamera{}, Printer: "p1"}, nil
		},
		Stop: func(context.Context, any) error { return nil },
	})
	require.NoError(t, err)

	done := make(chan struct{})
	ctx, cancel := context.WithCancel(context.Background())

	go func() {
		defer close(done)

		_ = running.Run(ctx)
	}()

	t.Cleanup(func() {
		cancel()
		<-done
	})

	require.Eventually(t, running.Serving, 5*time.Second, time.Millisecond)

	camera, err := supervised.AttachCamera(running)
	require.NoError(t, err)

	for range 2 * policy.Breaker.MinRequests {
		view, openErr := camera.Open(t.Context(), cameraapi.FormatMJPEG)
		require.NoError(t, openErr, "the camera is refused after its viewers left")

		read := make(chan error, 1)

		reading := make(chan struct{})

		go func() {
			close(reading)

			_, readErr := view.Body.Read(make([]byte, 1))
			read <- readErr
		}()

		<-reading
		require.NoError(t, view.Body.Close())
		require.Error(t, <-read)
	}
}
