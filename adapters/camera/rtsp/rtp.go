package rtsp

import (
	"encoding/binary"
	"fmt"
)

// The RTP header, RFC 3550 section 5.1. The fixed part is twelve bytes.
const (
	rtpHeader     = 12
	rtpExtension  = 0x10
	rtpPadding    = 0x20
	rtpCSRCMask   = 0x0F
	rtpMarkerMask = 0x80

	// The fragmentation unit flags of RFC 6184 section 5.8 and RFC 7798
	// section 4.4.3. They sit in the same two bits for both codecs: the first
	// fragment of a unit and the last one.
	fuStart = 0x80
	fuEnd   = 0x40

	// csrcWidth is the size of one contributing source identifier and of one
	// extension word.
	csrcWidth = 4

	// lengthField is the 16-bit size in front of every unit of an
	// aggregation packet, in both RFCs.
	lengthField = 2
)

// startCode is the Annex-B delimiter written before every unit.
//
//nolint:gochecknoglobals // a byte slice constant; Go has no other spelling.
var startCode = []byte{0, 0, 0, 1}

// unpacker turns the RTP payloads of one video codec into an Annex-B
// elementary stream.
type unpacker interface {
	// append reads one RTP packet and appends the NAL units it completed to
	// out, Annex-B framed. A fragment that completes no unit appends nothing.
	append(out []byte, packet []byte) ([]byte, error)
}

// newUnpacker returns the depacketiser for the codec the SDP described.
func newUnpacker(kind codec, limit int) unpacker {
	if kind == codecH265 {
		return newH265Depacketizer(limit)
	}

	return newDepacketizer(limit)
}

// reassembly rebuilds one NAL unit a device spread over several fragmentation
// units. Both codecs fragment the same way and differ only in the header.
type reassembly struct {
	unit  []byte
	limit int
	inFU  bool
	lost  bool
}

// fragment adds one fragment to the unit being rebuilt and appends the unit to
// out when this fragment ends it. header is the unit's own NAL header, which
// the first fragment carries in a rewritten form. A fragment without its start
// is dropped, because a decoder would misread half a unit.
func (r *reassembly) fragment(out, header, data []byte, start, end bool) ([]byte, error) {
	switch {
	case start:
		r.unit = append(r.unit[:0], header...)
		r.inFU = true
		r.lost = false
	case !r.inFU:
		// The start of this unit was never seen.
		return out, nil
	}

	if len(r.unit)+len(data) > r.limit {
		r.inFU = false
		r.lost = true
		r.unit = r.unit[:0]

		return out, fmt.Errorf("%w: a fragmented unit passed %d bytes", ErrHandshake, r.limit)
	}

	r.unit = append(r.unit, data...)

	if !end {
		return out, nil
	}

	r.inFU = false

	if r.lost {
		return out, nil
	}

	return appendUnit(out, r.unit), nil
}

// interrupt drops a unit being rebuilt when a packet of another shape arrives
// in the middle of it.
func (r *reassembly) interrupt() { r.inFU = false }

// aggregated unpacks the units of an aggregation packet. body starts at the
// first unit's length field.
func aggregated(out, body []byte) ([]byte, error) {
	for at := 0; at+lengthField <= len(body); {
		size := int(binary.BigEndian.Uint16(body[at:]))
		at += lengthField

		if size == 0 || at+size > len(body) {
			return out, fmt.Errorf("%w: an aggregated unit runs past the packet", ErrHandshake)
		}

		out = appendUnit(out, body[at:at+size])
		at += size
	}

	return out, nil
}

// rtpPayload strips the RTP header, its contributing sources, its extension
// and its padding.
func rtpPayload(packet []byte) ([]byte, error) {
	if len(packet) < rtpHeader {
		return nil, fmt.Errorf("%w: an RTP packet is %d bytes", ErrHandshake, len(packet))
	}

	at := rtpHeader + int(packet[0]&rtpCSRCMask)*csrcWidth
	if at > len(packet) {
		return nil, fmt.Errorf("%w: the contributing source list runs past the packet", ErrHandshake)
	}

	if packet[0]&rtpExtension != 0 {
		if at+csrcWidth > len(packet) {
			return nil, fmt.Errorf("%w: the extension header runs past the packet", ErrHandshake)
		}

		at += csrcWidth + int(binary.BigEndian.Uint16(packet[at+2:]))*csrcWidth
		if at > len(packet) {
			return nil, fmt.Errorf("%w: the extension runs past the packet", ErrHandshake)
		}
	}

	end := len(packet)

	if packet[0]&rtpPadding != 0 {
		pad := int(packet[end-1])
		if pad == 0 || end-pad < at {
			return nil, fmt.Errorf("%w: the padding runs past the packet", ErrHandshake)
		}

		end -= pad
	}

	return packet[at:end], nil
}

// marked reports whether the packet has the RTP marker bit set. For both
// codecs it marks the last packet of an access unit.
//
//nolint:unparam // no caller acts on the boundary yet; the read in rtsp.go keeps the bit decoded in one place.
func marked(packet []byte) bool {
	return len(packet) > 1 && packet[1]&rtpMarkerMask != 0
}

// appendUnit writes one NAL unit with its Annex-B start code.
func appendUnit(out []byte, unit []byte) []byte {
	out = append(out, startCode...)

	return append(out, unit...)
}
