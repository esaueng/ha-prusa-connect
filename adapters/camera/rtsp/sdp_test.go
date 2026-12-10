package rtsp

import (
	"testing"

	"github.com/stretchr/testify/require"
)

// unifi is the DESCRIBE answer of a UniFi Protect camera with its codec set to
// H.265, as the device sent it. Two audio tracks come before the video track.
const unifi = "v=0\r\n" +
	"o=- 377 0 IN IP4 10.77.1.1\r\n" +
	"s=F4E2C60D2E2C_0\r\n" +
	"c=IN IP4 10.77.1.1\r\n" +
	"t=0 0\r\n" +
	"a=recvonly\r\n" +
	"a=control:*\r\n" +
	"a=range:npt=now-\r\n" +
	"m=audio 0 RTP/AVP 96\r\n" +
	"a=recvonly\r\n" +
	"a=rtpmap:96 mpeg4-generic/48000/1\r\n" +
	"a=control:trackID=0\r\n" +
	"a=fmtp:96 streamtype=5; profile-level-id=15; mode=AAC-hbr; config=1188; SizeLength=13\r\n" +
	"m=audio 0 RTP/AVP 96\r\n" +
	"a=recvonly\r\n" +
	"a=rtpmap:96 opus/48000/2\r\n" +
	"a=control:trackID=1\r\n" +
	"m=video 0 RTP/AVP 97\r\n" +
	"a=recvonly\r\n" +
	"a=control:trackID=2\r\n" +
	"a=rtpmap:97 H265/90000\r\n" +
	"a=fmtp:97 sprop-vps=QAEMAf//AWAAAAMAgAAAAwAAAwCWrAk=; " +
	"sprop-sps=QgEBAWAAAAMAgAAAAwAAAwCWoAFQIAXp/ja7tTd3JdYC3AQEBBAAAD6AAAXcBBq0EAgg; " +
	"sprop-pps=RAHBcrCcHA5iQA==\r\n"

// The real camera's answer is read as one H.265 track, with its three
// parameter sets in decoding order: VPS, SPS, PPS.
func TestAUniFiCameraIsReadAsItsH265VideoTrack(t *testing.T) {
	t.Parallel()

	track, err := readSDP([]byte(unifi))
	require.NoError(t, err)

	require.Equal(t, codecH265, track.codec)
	require.Equal(t, "trackID=2", track.control)
	require.Equal(t, uint8(97), track.payload)
	require.Len(t, track.parameters, 3)

	for at, kind := range []uint8{32, 33, 34} {
		require.Equal(t, kind, h265Type(track.parameters[at][0]),
			"parameter set %d is not in VPS, SPS, PPS order", at)
	}
}

// What readSDP refuses, and what it reads, beyond the real camera above.
func TestTheVideoTrackIsChosenOrRefusedWithAReason(t *testing.T) {
	t.Parallel()

	const head = "v=0\r\ns=-\r\nt=0 0\r\n"

	refused := map[string]struct {
		sdp  string
		want error
	}{
		"no video": {
			head + "m=audio 0 RTP/AVP 96\r\na=rtpmap:96 opus/48000/2\r\n", ErrNoVideo,
		},
		"VP8 video": {
			head + "m=video 0 RTP/AVP 96\r\na=rtpmap:96 VP8/90000\r\n", ErrNoVideo,
		},
		"a static JPEG payload type": {
			head + "m=video 0 RTP/AVP 26\r\n", ErrNoVideo,
		},
		"keys on the video track": {
			head + "m=video 0 RTP/AVP 97\r\na=rtpmap:97 H265/90000\r\n" +
				"a=crypto:1 AES_CM_128_HMAC_SHA1_80 inline:abc\r\n", ErrEncrypted,
		},
		"keys for the whole session": {
			head + "a=crypto:1 AES_CM_128_HMAC_SHA1_80 inline:abc\r\n" +
				"m=video 0 RTP/AVP 96\r\na=rtpmap:96 H264/90000\r\n", ErrEncrypted,
		},
		"H.265 sent out of decoding order": {
			head + "m=video 0 RTP/AVP 97\r\na=rtpmap:97 H265/90000\r\n" +
				"a=fmtp:97 sprop-max-don-diff=2\r\n", ErrNoVideo,
		},
	}

	for name, tc := range refused {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			_, err := readSDP([]byte(tc.sdp))
			require.ErrorIs(t, err, tc.want)
		})
	}

	read := map[string]struct {
		sdp  string
		want codec
	}{
		"a dynamic type with no rtpmap, as an older camera sends": {
			head + "m=video 0 RTP/AVP 96\r\n", codecH264,
		},
		"keys on the audio track only": {
			head + "m=audio 0 RTP/AVP 96\r\na=crypto:1 AES_CM_128_HMAC_SHA1_80 inline:abc\r\n" +
				"m=video 0 RTP/AVP 96\r\na=rtpmap:96 H264/90000\r\n", codecH264,
		},
		"a VP8 track before an H.265 one": {
			head + "m=video 0 RTP/AVP 96\r\na=rtpmap:96 VP8/90000\r\n" +
				"m=video 0 RTP/AVP 97\r\na=rtpmap:97 h265/90000\r\n", codecH265,
		},
		"H.265 with a decoding order difference of zero": {
			head + "m=video 0 RTP/AVP 97\r\na=rtpmap:97 H265/90000\r\n" +
				"a=fmtp:97 sprop-max-don-diff=0\r\n", codecH265,
		},
	}

	for name, tc := range read {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			track, err := readSDP([]byte(tc.sdp))
			require.NoError(t, err)
			require.Equal(t, tc.want, track.codec)
		})
	}
}
