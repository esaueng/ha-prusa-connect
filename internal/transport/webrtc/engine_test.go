package webrtc

import (
	"io"
	"log/slog"
	"net"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/pion/ice/v4"
	pion "github.com/pion/webrtc/v4"
	"github.com/stretchr/testify/require"
)

// settle is how long a case waits for a peer connection to reach a state. ICE
// over loopback completes in tens of milliseconds; this is the ceiling before
// the case is a failure rather than a slow machine.
const settle = 20 * time.Second

// TestABrowserReceivesTheCamerasPicturesAsRTP is the whole feature in one case.
//
// A viewer offers, this engine answers, and the pictures the camera produced
// arrive as H.264 RTP on the viewer's track. The viewer here is a second peer
// connection rather than a browser, so what it proves is the negotiation and the
// packetisation. Whether a decoder is happy with the bytes is a different claim
// and it is not made here.
func TestABrowserReceivesTheCamerasPicturesAsRTP(t *testing.T) {
	t.Parallel()

	engine := newEngine(t)
	frames := newCamera(t, 40*time.Millisecond)

	viewer, offer := newViewer(t)

	packets := make(chan *pion.TrackRemote, 1)
	viewer.OnTrack(func(track *pion.TrackRemote, _ *pion.RTPReceiver) {
		select {
		case packets <- track:
		default:
		}
	})

	answer, err := engine.Offer(t.Context(), offer, CodecH264, frames)
	require.NoError(t, err)
	require.Contains(t, answer, "m=video", "the answer carries no video, so there is nothing to play")

	require.NoError(t, viewer.SetRemoteDescription(
		pion.SessionDescription{Type: pion.SDPTypeAnswer, SDP: answer}))

	var track *pion.TrackRemote

	select {
	case track = <-packets:
	case <-time.After(settle):
		t.Fatal("no track ever arrived on the viewer, so the negotiation produced nothing to play")
	}

	require.Equal(t, pion.MimeTypeH264, track.Codec().MimeType)

	// Enough packets that the first one is not a fluke, and few enough that a
	// stalled relay fails the case rather than hanging it.
	var payload int

	for range 8 {
		require.NoError(t, track.SetReadDeadline(time.Now().Add(settle)))

		packet, _, readErr := track.ReadRTP()
		require.NoError(t, readErr, "the track stopped delivering after %d packets", payload)

		payload += len(packet.Payload)
	}

	require.Positive(t, payload, "eight packets arrived carrying no payload at all")
}

// An H.265 camera arrives as H.265 RTP on a viewer that offered H.265, which
// Chrome 136 and later and Safari do. Nothing is converted on the way.
func TestAnH265CameraArrivesAsH265RTP(t *testing.T) {
	t.Parallel()

	engine := newEngine(t)
	frames := newH265Camera(t, 40*time.Millisecond)

	viewer, offer := newViewer(t)

	codecs, err := engine.Codecs(offer)
	require.NoError(t, err)
	require.Equal(t, []Codec{CodecH264, CodecH265}, codecs)

	tracks := make(chan *pion.TrackRemote, 1)
	viewer.OnTrack(func(track *pion.TrackRemote, _ *pion.RTPReceiver) {
		select {
		case tracks <- track:
		default:
		}
	})

	answer, err := engine.Offer(t.Context(), offer, CodecH265, frames)
	require.NoError(t, err)
	require.NoError(t, viewer.SetRemoteDescription(
		pion.SessionDescription{Type: pion.SDPTypeAnswer, SDP: answer}))

	var track *pion.TrackRemote

	select {
	case track = <-tracks:
	case <-time.After(settle):
		t.Fatal("no track ever arrived on the viewer")
	}

	require.Equal(t, pion.MimeTypeH265, track.Codec().MimeType)

	// The keyframe's three slices are one access unit, so the marker bit is
	// set once for them, on the last packet of the third slice.
	marks := 0

	for range 12 {
		require.NoError(t, track.SetReadDeadline(time.Now().Add(settle)))

		packet, _, readErr := track.ReadRTP()
		require.NoError(t, readErr)

		if packet.Marker {
			marks++
		}
	}

	require.Positive(t, marks, "twelve packets and no picture was ever marked complete")
}

// A browser that does not offer H.265 is refused for an H.265 camera before a
// peer connection is built, and the camera stream is given back. Firefox is
// that browser.
func TestAnOfferWithoutH265IsRefusedForAnH265Camera(t *testing.T) {
	t.Parallel()

	engine := newEngine(t)
	frames := newH265Camera(t, time.Hour)

	// A browser states its H.264 format parameters. Without them the media
	// engine matches the entry only by name, and an exact VP8 match beside it
	// then leaves H.264 out of the negotiation altogether.
	_, offer := newViewerOfferingCodecs(t, false, []pion.RTPCodecCapability{
		{MimeType: pion.MimeTypeH264, ClockRate: 90000, SDPFmtpLine: browserH264},
		{MimeType: pion.MimeTypeVP8, ClockRate: 90000},
	})

	codecs, err := engine.Codecs(offer)
	require.NoError(t, err)
	require.Equal(t, []Codec{CodecH264}, codecs)

	_, err = engine.Offer(t.Context(), offer, CodecH265, frames)
	require.ErrorIs(t, err, ErrCodecNotOffered)
	require.True(t, frames.isClosed(), "a refused offer kept the camera stream open")
}

// A browser can name H.265 and the media engine still leave it out. An H.265
// entry of the Main 10 profile matches the engine's Main entry only by name,
// and the engine drops such an entry when another one, here H.264, matches
// exactly. Reading the offer as H.265 would open the camera for a negotiation
// that then fails, so it reads as not offered, before the camera is touched.
// Main 10 offered alone is answered: a Main 10 decoder plays Main.
func TestAnOfferOfAnotherH265ProfileDoesNotCountAsH265(t *testing.T) {
	t.Parallel()

	engine := newEngine(t)
	frames := newH265Camera(t, time.Hour)

	// The format parameters are a browser's. An H.264 entry the media engine
	// matches exactly is what makes it drop an H.265 entry it only half
	// matches. The check has to see that, or the camera opens for a negotiation
	// that then fails.
	_, offer := newViewerOfferingCodecs(t, false, []pion.RTPCodecCapability{
		{
			MimeType: pion.MimeTypeH264, ClockRate: 90000, SDPFmtpLine: browserH264,
		},
		{
			MimeType: pion.MimeTypeH265, ClockRate: 90000,
			SDPFmtpLine: "level-id=180;profile-id=2;tier-flag=0;tx-mode=SRST",
		},
	})
	require.Contains(t, offer, "H265/90000", "the case needs an offer that names H.265")

	codecs, err := engine.Codecs(offer)
	require.NoError(t, err)
	require.Equal(t, []Codec{CodecH264}, codecs)

	_, err = engine.Offer(t.Context(), offer, CodecH265, frames)
	require.ErrorIs(t, err, ErrCodecNotOffered)
	require.True(t, frames.isClosed(), "a refused offer kept the camera stream open")
}

// Main 10 offered alone is answered in H.265. The media engine keeps an entry
// it matches only by name when nothing matches exactly, and a decoder of Main
// 10 plays the Main profile a camera sends.
func TestAnOfferOfMain10AloneIsAnsweredInH265(t *testing.T) {
	t.Parallel()

	_, offer := newViewerOfferingCodecs(t, false, []pion.RTPCodecCapability{{
		MimeType: pion.MimeTypeH265, ClockRate: 90000,
		SDPFmtpLine: "level-id=180;profile-id=2;tier-flag=0;tx-mode=SRST",
	}})

	codecs, err := newEngine(t).Codecs(offer)
	require.NoError(t, err)
	require.Equal(t, []Codec{CodecH265}, codecs)
}

// A browser that only sends video receives none, whatever codecs it names.
func TestASendOnlyOfferCannotReceiveACamera(t *testing.T) {
	t.Parallel()

	_, offer := newViewerOffering(t, []string{pion.MimeTypeH264, pion.MimeTypeH265})
	require.Contains(t, offer, "a=recvonly")

	for _, turned := range []string{"a=sendonly", "a=inactive"} {
		codecs, err := newEngine(t).Codecs(strings.Replace(offer, "a=recvonly", turned, 1))
		require.NoError(t, err)
		require.Empty(t, codecs, turned)
	}
}

// A camera is one track, and an offer of two video sections is not one this
// engine answers. The media engine pools the codecs of every section, so the
// track could go out on one section with another's payload type, or on a
// section the browser turned off. The refusal comes before the camera opens.
func TestAnOfferOfTwoVideoSectionsIsNotAnOfferForACamera(t *testing.T) {
	t.Parallel()

	offer := newViewerOfferingSections(t, false,
		[]pion.RTPCodecCapability{{MimeType: pion.MimeTypeH264, ClockRate: 90000, SDPFmtpLine: browserH264}},
		[]pion.RTPCodecCapability{{MimeType: pion.MimeTypeH265, ClockRate: 90000}},
	)
	require.Equal(t, 2, strings.Count(offer, "m=video"), "the case needs two video sections")

	engine := newEngine(t)

	_, err := engine.Codecs(offer)
	require.ErrorIs(t, err, ErrNotAnOffer)

	frames := newH265Camera(t, time.Hour)
	_, err = engine.Offer(t.Context(), offer, CodecH265, frames)
	require.ErrorIs(t, err, ErrNotAnOffer)
	require.True(t, frames.isClosed(), "a refused offer kept the camera stream open")
}

// A bundle-only section is offered with a port of zero on purpose, RFC 9143
// section 7.2, and takes its transport from the bundle. It is a section the
// browser receives on, not one it turned off.
func TestABundleOnlyVideoSectionIsOneTheBrowserReceivesOn(t *testing.T) {
	t.Parallel()

	offer := newViewerOfferingSections(t, true,
		[]pion.RTPCodecCapability{{MimeType: pion.MimeTypeH264, ClockRate: 90000, SDPFmtpLine: browserH264}})

	video := strings.Index(offer, "m=video 9 ")
	require.Positive(t, video, "the case needs a video section after the audio one")

	line := strings.Index(offer[video:], "\r\n") + video + len("\r\n")
	bundled := strings.Replace(offer[:line], "m=video 9 ", "m=video 0 ", 1) + "a=bundle-only\r\n" + offer[line:]

	codecs, err := newEngine(t).Codecs(bundled)
	require.NoError(t, err)
	require.Equal(t, []Codec{CodecH264}, codecs)

	codecs, err = newEngine(t).Codecs(strings.Replace(bundled, "a=bundle-only\r\n", "", 1))
	require.NoError(t, err)
	require.Empty(t, codecs, "a section with a port of zero and no bundle-only is turned off")

	// RFC 9143 section 6: bundle-only on a section outside every BUNDLE group
	// is discarded, and the port of zero then turns the section off.
	require.Contains(t, bundled, "a=group:BUNDLE 0 1\r\n", "the case needs the video in the group")

	codecs, err = newEngine(t).Codecs(strings.Replace(bundled, "a=group:BUNDLE 0 1\r\n", "a=group:BUNDLE 0\r\n", 1))
	require.NoError(t, err)
	require.Empty(t, codecs, "a bundle-only section outside the BUNDLE group is turned off")

	// The group's semantics is its whole first token, RFC 5888 section 5.
	codecs, err = newEngine(t).Codecs(strings.Replace(bundled,
		"a=group:BUNDLE 0 1\r\n", "a=group:BUNDLE 0\r\na=group:BUNDLEX 1\r\n", 1))
	require.NoError(t, err)
	require.Empty(t, codecs, "a bundle-only section in a group that is not BUNDLE is turned off")
}

// An offer whose video names neither codec reads as no codec rather than as an
// error, so the caller can say the browser cannot play the camera.
func TestAnOfferOfNeitherCodecReadsAsNone(t *testing.T) {
	t.Parallel()

	_, offer := newViewerOffering(t, []string{pion.MimeTypeVP8})

	codecs, err := newEngine(t).Codecs(offer)
	require.NoError(t, err)
	require.Empty(t, codecs)
}

// A viewer who stops watching gives the camera back. The stream is what holds
// the instance's bulkhead slot and the device socket, so a view that ended
// without closing it is a slot nothing ever returns.
func TestAViewerGoingAwayClosesTheCameraStream(t *testing.T) {
	t.Parallel()

	frames := newCamera(t, 20*time.Millisecond)
	viewer, track := watching(t, newEngine(t), frames)

	// One packet read, so the view is playing rather than still negotiating.
	// A viewer that closes before it ever connects is the deadline's case and
	// it has its own.
	require.NoError(t, track.SetReadDeadline(time.Now().Add(settle)))

	_, _, err := track.ReadRTP()
	require.NoError(t, err)

	require.NoError(t, viewer.Close())

	require.Eventually(t, frames.isClosed, settle, 100*time.Millisecond,
		"the viewer went away and the camera stream is still open, so its bulkhead slot never comes back")
}

// watching negotiates one view and returns it once the pictures are arriving.
func watching(t *testing.T, engine *Engine, frames io.ReadCloser) (*pion.PeerConnection, *pion.TrackRemote) {
	t.Helper()

	viewer, offer := newViewer(t)

	tracks := make(chan *pion.TrackRemote, 1)
	viewer.OnTrack(func(track *pion.TrackRemote, _ *pion.RTPReceiver) {
		select {
		case tracks <- track:
		default:
		}
	})

	answer, err := engine.Offer(t.Context(), offer, CodecH264, frames)
	require.NoError(t, err)
	require.NoError(t, viewer.SetRemoteDescription(
		pion.SessionDescription{Type: pion.SDPTypeAnswer, SDP: answer}))

	select {
	case track := <-tracks:
		return viewer, track
	case <-time.After(settle):
		t.Fatal("no track ever arrived on the viewer, so the negotiation produced nothing to play")
	}

	return nil, nil
}

// A client that asks for an answer and never dials holds a camera's bulkhead
// slot and a device socket for as long as the process runs. The connect
// deadline is what takes them back.
func TestAViewerThatNeverDialsGivesTheCameraBackAtTheDeadline(t *testing.T) {
	t.Parallel()

	engine := newEngineWithTimeout(t, 200*time.Millisecond)
	frames := newCamera(t, time.Hour)

	_, offer := newViewer(t)

	_, err := engine.Offer(t.Context(), offer, CodecH264, frames)
	require.NoError(t, err)

	require.Eventually(t, frames.isClosed, settle, 20*time.Millisecond,
		"the answer was never dialled and the camera stream is still open")
}

// The deadline bounds the wait for the browser and never the negotiation.
//
// A deadline of one millisecond is shorter than any negotiation, which is what
// a loaded runner makes of a longer one. A clock started before the answer
// existed closed the peer connection the negotiation was still building, and
// the caller was told its offer was not an offer. The deadline still runs once
// the answer is out, so the stream comes back as it always did.
func TestADeadlineShorterThanTheNegotiationStillAnswers(t *testing.T) {
	t.Parallel()

	engine := newEngineWithTimeout(t, time.Millisecond)
	frames := newCamera(t, time.Hour)

	_, offer := newViewer(t)

	answer, err := engine.Offer(t.Context(), offer, CodecH264, frames)
	require.NoError(t, err,
		"the connect deadline closed the connection it was still negotiating")
	require.Contains(t, answer, "m=video")

	require.Eventually(t, frames.isClosed, settle, 20*time.Millisecond,
		"the answer was never dialled and the camera stream is still open")
}

// Every address either half puts in its SDP is a loopback one.
//
// A candidate names an address a socket is bound on, so one naming a real
// interface is a socket another machine can reach. On Windows the firewall
// then asks the person at the keyboard to allow the test binary, on every run.
func TestEveryCandidateTheseTestsGatherIsOnTheLoopback(t *testing.T) {
	t.Parallel()

	engine := newEngine(t)
	frames := newCamera(t, time.Hour)

	viewer, offer := newViewer(t)

	answer, err := engine.Offer(t.Context(), offer, CodecH264, frames)
	require.NoError(t, err)
	require.NoError(t, viewer.SetRemoteDescription(
		pion.SessionDescription{Type: pion.SDPTypeAnswer, SDP: answer}))

	for name, sdp := range map[string]string{
		"the viewer's offer":   offer,
		"this engine's answer": answer,
	} {
		found := 0

		for line := range strings.SplitSeq(sdp, "\n") {
			if !strings.Contains(line, "candidate:") {
				continue
			}

			parts := strings.Fields(strings.TrimSpace(line))
			require.GreaterOrEqual(t, len(parts), 5, "%s carries a candidate this test cannot read: %s", name, line)

			address := net.ParseIP(parts[4])
			require.NotNil(t, address, "%s names something that is not an address: %s", name, line)
			require.True(t, address.IsLoopback(),
				"%s gathered %s, so a socket was bound off the loopback", name, address)

			found++
		}

		require.Positive(t, found, "%s carries no candidate at all", name)
	}
}

// A body that is not an offer is the caller's own request and it is refused
// before a peer connection is built for it. The camera stream goes back either
// way, because it was opened before the offer was read.
func TestABodyThatIsNotAnOfferIsRefusedAndTheCameraGoesBack(t *testing.T) {
	t.Parallel()

	for name, body := range map[string]struct {
		offer string
		want  error
	}{
		"empty":     {offer: "", want: ErrNotAnOffer},
		"prose":     {offer: "this is not an SDP", want: ErrNotAnOffer},
		"audioOnly": {offer: audioOnlyOffer, want: ErrNotAnOffer},
		// Refused for its size, and refused before a peer connection is built
		// for it. A body that reaches the SDP parser has already been read into
		// memory and parsed, which is the work the ceiling exists to refuse.
		"tooLarge": {offer: strings.Repeat("a", offerCeiling+1), want: ErrOfferTooLarge},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			frames := newCamera(t, time.Hour)

			_, err := newEngine(t).Offer(t.Context(), body.offer, CodecH264, frames)
			require.ErrorIs(t, err, body.want,
				"a body this server cannot answer was reported as something else")
			require.True(t, frames.isClosed(),
				"the offer was refused and the camera stream stayed open")
		})
	}
}

// A driver that declared h264/annexb and framed something else ends the view
// rather than putting the bytes on a browser's decoder.
func TestAStreamThatIsNotH264EndsTheViewRatherThanReachingTheBrowser(t *testing.T) {
	t.Parallel()

	engine := newEngine(t)
	frames := &camera{body: io.NopCloser(strings.NewReader(
		"--prusaframe\r\nContent-Type: image/jpeg\r\n\r\n\xff\xd8\xff"))}

	_, offer := newViewer(t)

	_, err := engine.Offer(t.Context(), offer, CodecH264, frames)
	require.NoError(t, err, "the negotiation is answered; it is the relay that then finds the bytes wrong")

	require.Eventually(t, frames.isClosed, settle, 20*time.Millisecond,
		"the driver framed something that is not H.264 and the view stayed open")
}

// audioOnlyOffer is a well-formed offer with nothing this engine can fill. It
// is the shape a client sends by asking for the wrong kind of transceiver.
const audioOnlyOffer = "v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n" +
	"m=audio 9 UDP/TLS/RTP/SAVPF 111\r\nc=IN IP4 0.0.0.0\r\na=recvonly\r\na=mid:0\r\n"

func newEngine(t *testing.T) *Engine { return newEngineWithTimeout(t, 0) }

func newEngineWithTimeout(t *testing.T, timeout time.Duration) *Engine {
	t.Helper()

	// Loopback only, here and on the viewer below. Gathering on every
	// interface binds a UDP socket on each one, and on Windows the firewall
	// then asks the person at the keyboard to allow the test binary every run.
	engine, err := New(Config{
		Logger:         discard(),
		ConnectTimeout: timeout,
		LoopbackOnly:   true,
	})
	require.NoError(t, err)

	return engine
}

// newViewer is the browser's half: one recvonly video transceiver, offered with
// pion's default codecs, which include H.264 and H.265. It returns the offer
// with its candidates already gathered.
func newViewer(t *testing.T) (*pion.PeerConnection, string) {
	t.Helper()

	return newViewerOffering(t, nil)
}

// newViewerOffering is newViewer for a browser that receives only the codecs
// named, the way Firefox offers no H.265. Nil offers pion's defaults.
func newViewerOffering(t *testing.T, mimeTypes []string) (*pion.PeerConnection, string) {
	t.Helper()

	var codecs []pion.RTPCodecCapability
	for _, mimeType := range mimeTypes {
		codecs = append(codecs, pion.RTPCodecCapability{MimeType: mimeType, ClockRate: 90000})
	}

	return newViewerOfferingCodecs(t, mimeTypes == nil, codecs)
}

// browserH264 is the H.264 format a browser offers first.
const browserH264 = "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f"

// newViewerOfferingCodecs is newViewerOffering with each codec stated in full,
// format parameters included, or the defaults when defaults is set.
func newViewerOfferingCodecs(
	t *testing.T, defaults bool, codecs []pion.RTPCodecCapability,
) (*pion.PeerConnection, string) {
	t.Helper()

	settings := pion.SettingEngine{}
	settings.SetIncludeLoopbackCandidate(true)
	keepLoopbackOnly(&settings)
	// pion asks for .local candidates over mDNS unless told not to, and that
	// opens a socket on port 5353 of every address, whatever the filters say.
	settings.SetICEMulticastDNSMode(ice.MulticastDNSModeDisabled)

	media := &pion.MediaEngine{}
	if defaults {
		require.NoError(t, media.RegisterDefaultCodecs())
	}

	for at, codec := range codecs {
		require.NoError(t, media.RegisterCodec(pion.RTPCodecParameters{
			RTPCodecCapability: codec,
			PayloadType:        pion.PayloadType(96 + at),
		}, pion.RTPCodecTypeVideo))
	}

	peer, err := pion.NewAPI(pion.WithSettingEngine(settings), pion.WithMediaEngine(media)).
		NewPeerConnection(pion.Configuration{})
	require.NoError(t, err)

	t.Cleanup(func() { _ = peer.Close() })

	_, err = peer.AddTransceiverFromKind(pion.RTPCodecTypeVideo,
		pion.RTPTransceiverInit{Direction: pion.RTPTransceiverDirectionRecvonly})
	require.NoError(t, err)

	offer, err := peer.CreateOffer(nil)
	require.NoError(t, err)

	gathered := pion.GatheringCompletePromise(peer)
	require.NoError(t, peer.SetLocalDescription(offer))

	select {
	case <-gathered:
	case <-time.After(settle):
		t.Fatal("the viewer never gathered a candidate")
	}

	return peer, peer.LocalDescription().SDP
}

// newViewerOfferingSections offers one receive-only video section per entry,
// each naming only its own codecs, behind an audio section when audioFirst is
// set. It does not gather, because the cases that use it read the offer and
// never connect.
func newViewerOfferingSections(
	t *testing.T, audioFirst bool, sections ...[]pion.RTPCodecCapability,
) string {
	t.Helper()

	media := &pion.MediaEngine{}

	if audioFirst {
		require.NoError(t, media.RegisterCodec(pion.RTPCodecParameters{
			RTPCodecCapability: pion.RTPCodecCapability{MimeType: pion.MimeTypeOpus, ClockRate: 48000, Channels: 2},
			PayloadType:        111,
		}, pion.RTPCodecTypeAudio))
	}

	payload := 96
	preferences := make([][]pion.RTPCodecParameters, len(sections))

	for at, codecs := range sections {
		for _, codec := range codecs {
			parameters := pion.RTPCodecParameters{RTPCodecCapability: codec, PayloadType: pion.PayloadType(payload)}
			require.NoError(t, media.RegisterCodec(parameters, pion.RTPCodecTypeVideo))

			preferences[at] = append(preferences[at], parameters)
			payload++
		}
	}

	peer, err := pion.NewAPI(pion.WithMediaEngine(media)).NewPeerConnection(pion.Configuration{})
	require.NoError(t, err)

	t.Cleanup(func() { _ = peer.Close() })

	if audioFirst {
		_, err = peer.AddTransceiverFromKind(pion.RTPCodecTypeAudio,
			pion.RTPTransceiverInit{Direction: pion.RTPTransceiverDirectionRecvonly})
		require.NoError(t, err)
	}

	for _, preferred := range preferences {
		transceiver, added := peer.AddTransceiverFromKind(pion.RTPCodecTypeVideo,
			pion.RTPTransceiverInit{Direction: pion.RTPTransceiverDirectionRecvonly})
		require.NoError(t, added)
		require.NoError(t, transceiver.SetCodecPreferences(preferred))
	}

	offer, err := peer.CreateOffer(nil)
	require.NoError(t, err)

	return offer.SDP
}

// camera is a device producing one keyframe and then pictures for ever, at the
// cadence the case asks for. It reports whether the host closed it, which is
// what every leak case here reads.
type camera struct {
	body   io.ReadCloser
	closed atomic.Bool
}

// newCamera is an endless H.264 stream. The pause between pictures is what
// makes it a live source rather than a file: a relay tested against a file
// reaches the end and stops for the wrong reason.
func newCamera(t *testing.T, cadence time.Duration) *camera {
	t.Helper()

	return newCameraOf(t, cadence,
		annexB(unit(headerSPS, 6), unit(headerPPS, 4), unit(headerIDR, 900)),
		annexB(unit(headerNonIDR, 400)))
}

// newH265Camera is the same endless stream in H.265: the three parameter sets
// and a keyframe of three slices, then pictures of three slices.
func newH265Camera(t *testing.T, cadence time.Duration) *camera {
	t.Helper()

	return newCameraOf(t, cadence,
		annexB(unit265(type265VPS, 6), unit265(type265SPS, 6), unit265(type265PPS, 4),
			unit265(type265IDR, 900), laterSlice265(type265IDR, 900), laterSlice265(type265IDR, 900)),
		annexB(unit265(type265Trail, 400), laterSlice265(type265Trail, 400), laterSlice265(type265Trail, 400)))
}

// newCameraOf writes opening once and then picture at every cadence.
func newCameraOf(t *testing.T, cadence time.Duration, opening, picture []byte) *camera {
	t.Helper()

	reader, writer := io.Pipe()
	stop := make(chan struct{})

	t.Cleanup(func() {
		close(stop)
		_ = writer.CloseWithError(io.EOF)
	})

	go func() {
		if _, err := writer.Write(opening); err != nil {
			return
		}

		for {
			select {
			case <-stop:
				return
			case <-time.After(cadence):
			}

			if _, err := writer.Write(picture); err != nil {
				return
			}
		}
	}()

	return &camera{body: reader}
}

func (c *camera) Read(p []byte) (int, error) { return c.body.Read(p) }

func (c *camera) Close() error {
	c.closed.Store(true)

	return c.body.Close()
}

func (c *camera) isClosed() bool { return c.closed.Load() }

// discard is a logger nothing reads, so a case's output is its assertions.
func discard() *slog.Logger {
	return slog.New(slog.DiscardHandler)
}
