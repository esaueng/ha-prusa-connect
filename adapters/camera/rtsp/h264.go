package rtsp

// The RTP payload types of RFC 6184 for H.264. Types 1 to 23 are one whole NAL
// unit. 24 aggregates several units and 28 fragments one.
const (
	payloadSTAPA uint8 = 24
	payloadFUA   uint8 = 28

	// h264TypeMask reads nal_unit_type out of the one-byte H.264 NAL header.
	h264TypeMask = 0x1F
)

// depacketizer turns RFC 6184 RTP payloads into an H.264 Annex-B elementary
// stream. It uses only the standard library, so a driver adds no media
// dependency.
type depacketizer struct {
	reassembly
}

func newDepacketizer(limit int) *depacketizer {
	return &depacketizer{reassembly: reassembly{limit: limit}}
}

// append reads one RTP packet and appends the NAL units it completed to out,
// Annex-B framed. A fragment that completes no unit appends nothing.
func (d *depacketizer) append(out []byte, packet []byte) ([]byte, error) {
	payload, err := rtpPayload(packet)
	if err != nil {
		return out, err
	}

	if len(payload) == 0 {
		return out, nil
	}

	switch payload[0] & h264TypeMask {
	case payloadSTAPA:
		d.interrupt()

		return aggregated(out, payload[1:])
	case payloadFUA:
		return d.fragmentA(out, payload)
	default:
		d.interrupt()

		return appendUnit(out, payload), nil
	}
}

// fragmentA reassembles a FU-A: one unit spread over several packets. The
// unit's header is the indicator's NRI bits and the FU header's type.
func (d *depacketizer) fragmentA(out []byte, payload []byte) ([]byte, error) {
	const fuaHeader = 2

	if len(payload) <= fuaHeader {
		return out, nil
	}

	header := []byte{payload[0]&0xE0 | payload[1]&h264TypeMask}

	return d.fragment(out, header, payload[fuaHeader:],
		payload[1]&fuStart != 0, payload[1]&fuEnd != 0)
}
