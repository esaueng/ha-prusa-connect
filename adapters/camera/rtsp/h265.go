package rtsp

import "fmt"

// The RTP payload types of RFC 7798 for H.265. Types 0 to 47 are one whole NAL
// unit. 48 aggregates several units, 49 fragments one, and 50 wraps one of the
// others with extra header fields. 51 to 63 are unassigned.
const (
	payloadAP   uint8 = 48
	payloadFU   uint8 = 49
	payloadPACI uint8 = 50

	// h265Header is the size of the H.265 NAL unit header and of the RTP
	// payload header, which has the same layout.
	h265Header = 2

	// h265TypeMask reads the six-bit type out of the first header byte once
	// it is shifted right by one.
	h265TypeMask = 0x3F

	// h265KeepMask keeps the forbidden bit and the top bit of the layer id
	// when the type bits of a header byte are rewritten.
	h265KeepMask = 0x81
)

// h265Type is the six-bit type of an H.265 NAL unit header or RTP payload
// header.
func h265Type(header byte) uint8 { return header >> 1 & h265TypeMask }

// h265Depacketizer turns RFC 7798 RTP payloads into an H.265 Annex-B
// elementary stream.
//
// It reads the packets of a session with sprop-max-don-diff of zero, where the
// transmission order is the decoding order and no packet carries a decoding
// order number. readSDP refuses a session that declares any other value.
type h265Depacketizer struct {
	reassembly
}

func newH265Depacketizer(limit int) *h265Depacketizer {
	return &h265Depacketizer{reassembly: reassembly{limit: limit}}
}

// append reads one RTP packet and appends the NAL units it completed to out,
// Annex-B framed. A fragment that completes no unit appends nothing.
func (d *h265Depacketizer) append(out []byte, packet []byte) ([]byte, error) {
	payload, err := rtpPayload(packet)
	if err != nil {
		return out, err
	}

	return d.payload(out, payload, true)
}

// payload reads one RTP payload. wrapped says whether a PACI may still be
// opened: RFC 7798 section 4.4.4 forbids a PACI inside a PACI.
func (d *h265Depacketizer) payload(out []byte, payload []byte, wrapped bool) ([]byte, error) {
	if len(payload) < h265Header {
		return out, nil
	}

	switch kind := h265Type(payload[0]); {
	case kind == payloadAP:
		d.interrupt()

		return aggregated(out, payload[h265Header:])
	case kind == payloadFU:
		return d.fragmentUnit(out, payload)
	case kind == payloadPACI && wrapped:
		return d.unwrap(out, payload)
	case kind >= payloadPACI:
		// An unassigned type, or a PACI inside a PACI. A receiver ignores a
		// type it does not know, RFC 7798 section 4.4.
		d.interrupt()

		return out, nil
	default:
		d.interrupt()

		return appendUnit(out, payload), nil
	}
}

// fragmentUnit reassembles a FU: one unit spread over several packets. The
// unit's header is the payload header with the FU header's type written into
// it.
func (d *h265Depacketizer) fragmentUnit(out []byte, payload []byte) ([]byte, error) {
	const fuHeader = h265Header + 1

	if len(payload) <= fuHeader {
		return out, nil
	}

	flags := payload[h265Header]
	header := []byte{payload[0]&h265KeepMask | (flags&h265TypeMask)<<1, payload[1]}

	return d.fragment(out, header, payload[fuHeader:], flags&fuStart != 0, flags&fuEnd != 0)
}

// unwrap opens a PACI, RFC 7798 section 4.4.4. Its header extension is
// skipped, and what follows is read as the payload the cType field names.
func (d *h265Depacketizer) unwrap(out []byte, payload []byte) ([]byte, error) {
	const paciHeader = h265Header + 2

	if len(payload) < paciHeader {
		return out, nil
	}

	// A, cType (6 bits), PHSsize (5 bits), F0, F1, F2 and Y. PHSsize is the
	// last bit of the third byte and the top four bits of the fourth.
	const sizeTopBit, sizeLowBits = 0x01, 4

	kind := payload[2] >> 1 & h265TypeMask
	extension := int(payload[2]&sizeTopBit)<<sizeLowBits | int(payload[3]>>sizeLowBits)

	at := paciHeader + extension
	if at > len(payload) {
		return out, fmt.Errorf("%w: a PACI header extension runs past the packet", ErrHandshake)
	}

	inner := make([]byte, 0, h265Header+len(payload)-at)
	inner = append(inner, payload[0]&h265KeepMask|kind<<1, payload[1])
	inner = append(inner, payload[at:]...)

	return d.payload(out, inner, false)
}
