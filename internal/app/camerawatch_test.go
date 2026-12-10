package app

import (
	"context"
	"errors"
	"io"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/prusa3d/prusa-connect/internal/transport/webrtc"
	"github.com/prusa3d/prusa-connect/sdk/cameraapi"
)

// codecCamera is an RTSP camera as the host sees it: it declares both codecs
// and refuses the one its device does not send. It counts every Open, which is
// one DESCRIBE on a real device.
type codecCamera struct {
	sends  cameraapi.Format
	broken error
	opened []cameraapi.Format
	// live is the streams opened and not yet closed.
	live atomic.Int32
}

// countedBody is a stream body that tells its camera when it is closed.
type countedBody struct {
	io.Reader

	camera *codecCamera
}

func (b countedBody) Close() error {
	b.camera.live.Add(-1)

	return nil
}

func (c *codecCamera) Open(_ context.Context, format cameraapi.Format) (cameraapi.Stream, error) {
	c.opened = append(c.opened, format)

	if c.broken != nil {
		return cameraapi.Stream{}, c.broken
	}

	if format != c.sends {
		return cameraapi.Stream{}, cameraapi.ErrFormatNotSupported
	}

	c.live.Add(1)

	return cameraapi.Stream{Body: countedBody{Reader: strings.NewReader(""), camera: c}, MediaType: ""}, nil
}

// The stream is opened in the camera's codec when the browser plays it, and a
// browser that does not play it is told which codec it was, once a stream in
// that codec has opened.
func TestTheLiveViewIsOpenedInACodecTheBrowserPlays(t *testing.T) {
	t.Parallel()

	both := []cameraapi.Format{cameraapi.FormatH264AnnexB, cameraapi.FormatH265AnnexB}
	h265First := []cameraapi.Format{cameraapi.FormatH265AnnexB, cameraapi.FormatH264AnnexB}
	chrome := []webrtc.Codec{webrtc.CodecH264, webrtc.CodecH265}
	firefox := []webrtc.Codec{webrtc.CodecH264}

	cases := map[string]struct {
		sends     cameraapi.Format
		declared  []cameraapi.Format
		playable  []webrtc.Codec
		codec     webrtc.Codec
		refusal   webrtc.Codec
		notFound  bool
		openCount int
	}{
		"an H.264 camera in Chrome": {
			sends: cameraapi.FormatH264AnnexB, declared: both, playable: chrome,
			codec: webrtc.CodecH264, openCount: 1,
		},
		"an H.265 camera in Chrome, before its codec is known": {
			sends: cameraapi.FormatH265AnnexB, declared: both, playable: chrome,
			codec: webrtc.CodecH265, openCount: 2,
		},
		"an H.265 camera in Chrome, once its codec is known": {
			sends: cameraapi.FormatH265AnnexB, declared: h265First, playable: chrome,
			codec: webrtc.CodecH265, openCount: 1,
		},
		"an H.265 camera in Firefox, before its codec is known": {
			sends: cameraapi.FormatH265AnnexB, declared: both, playable: firefox,
			refusal: webrtc.CodecH265, openCount: 2,
		},
		"an H.265 camera in Firefox, once its codec is known": {
			sends: cameraapi.FormatH265AnnexB, declared: h265First, playable: firefox,
			refusal: webrtc.CodecH265, openCount: 2,
		},
		"an H.264 camera in Firefox, after it was H.265": {
			sends: cameraapi.FormatH264AnnexB, declared: h265First, playable: firefox,
			codec: webrtc.CodecH264, openCount: 1,
		},
		// An offer of neither codec cannot be answered whatever the camera
		// sends, and the refusal still has to name what it sends. The
		// declaration does not say: an RTSP camera declares both until it is
		// dialled, and the one it lists first can be stale.
		"an H.264 camera and an offer of neither codec": {
			sends: cameraapi.FormatH264AnnexB, declared: both, playable: nil,
			refusal: webrtc.CodecH264, openCount: 1,
		},
		"an H.265 camera and an offer of neither codec, before its codec is known": {
			sends: cameraapi.FormatH265AnnexB, declared: both, playable: nil,
			refusal: webrtc.CodecH265, openCount: 2,
		},
		"an H.264 camera and an offer of neither codec, after it was H.265": {
			sends: cameraapi.FormatH264AnnexB, declared: h265First, playable: nil,
			refusal: webrtc.CodecH264, openCount: 2,
		},
		"an H.265 camera that declares only H.265, and an offer of neither": {
			sends: cameraapi.FormatH265AnnexB, declared: both[1:], playable: nil,
			refusal: webrtc.CodecH265, openCount: 1,
		},
		// A camera whose formats changed after it declared them sends no
		// video the relay carries. Naming the last codec left would blame the
		// browser for a camera that has no live view.
		"a camera that declared both codecs and now sends neither, in Firefox": {
			sends: cameraapi.FormatMJPEG, declared: both, playable: firefox,
			notFound: true, openCount: 2,
		},
		"a camera that declared both codecs and now sends neither, and an offer of neither": {
			sends: cameraapi.FormatMJPEG, declared: both, playable: nil,
			notFound: true, openCount: 2,
		},
		"a module camera that declares H.264 and sends nothing": {
			sends: cameraapi.FormatMJPEG, declared: both[:1], playable: chrome,
			notFound: true, openCount: 1,
		},
	}

	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			camera := &codecCamera{sends: tc.sends}

			view, codec, err := openPlayable(t.Context(), camera, tc.declared, tc.playable)

			require.Len(t, camera.opened, tc.openCount, "the camera was opened %v", camera.opened)

			var refused codecNotPlayableError

			switch {
			case tc.refusal != webrtc.CodecNone:
				require.ErrorAs(t, err, &refused)
				require.Equal(t, tc.refusal, refused.codec)
				require.Zero(t, camera.live.Load(), "a stream opened to learn the codec was left open")
			case tc.notFound:
				require.ErrorIs(t, err, cameraapi.ErrFormatNotSupported)
				require.NotErrorAs(t, err, &refused)
			default:
				require.NoError(t, err)
				require.Equal(t, tc.codec, codec)
				require.NoError(t, view.Body.Close())
			}
		})
	}
}

// A camera that cannot be reached is reported as that, and not as a codec the
// browser does not play.
func TestACameraThatFailsToOpenIsNotACodecRefusal(t *testing.T) {
	t.Parallel()

	unreachable := errors.New("dial: connection refused")
	camera := &codecCamera{broken: unreachable}

	_, _, err := openPlayable(t.Context(), camera,
		[]cameraapi.Format{cameraapi.FormatH264AnnexB, cameraapi.FormatH265AnnexB},
		[]webrtc.Codec{webrtc.CodecH264})
	require.ErrorIs(t, err, unreachable)
}
