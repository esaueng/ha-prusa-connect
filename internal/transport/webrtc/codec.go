package webrtc

import (
	"strings"

	pion "github.com/pion/webrtc/v4"
)

// Codec is a video codec this relay carries. It is never transcoded: the
// camera's codec is the codec the browser receives, so a view is only possible
// in a codec the browser's offer names.
type Codec int

// The codecs. The zero value is none.
const (
	CodecNone Codec = iota
	CodecH264
	CodecH265
)

// String is the codec's name as a person reads it.
func (c Codec) String() string {
	switch c {
	case CodecH264:
		return "H.264"
	case CodecH265:
		return "H.265"
	case CodecNone:
	}

	return "no codec"
}

// mimeType is the codec's name in an SDP rtpmap, as pion spells it.
func (c Codec) mimeType() string {
	if c == CodecH265 {
		return pion.MimeTypeH265
	}

	return pion.MimeTypeH264
}

// codecNamed reads an rtpmap encoding name.
func codecNamed(name string) Codec {
	switch strings.ToUpper(name) {
	case "H264":
		return CodecH264
	case "H265":
		return CodecH265
	}

	return CodecNone
}

// The NAL unit types this package acts on. The H.264 set is table 7-1 of
// ITU-T H.264 and the H.265 set is table 7-1 of ITU-T H.265. Each is the set
// that decides an access unit boundary or carries a parameter set.
const (
	unitNonIDR uint8 = 1
	unitIDR    uint8 = 5
	unitSEI    uint8 = 6
	unitSPS    uint8 = 7
	unitPPS    uint8 = 8
	unitAUD    uint8 = 9

	// The last VCL type of H.265. Types 0 to 31 are coded slices.
	unit265LastVCL uint8 = 31
	// The IRAP pictures of H.265, BLA through CRA and the two reserved IRAP
	// types after it. A decoder starts on any of them.
	unit265FirstIRAP uint8 = 16
	unit265LastIRAP  uint8 = 23
	unit265VPS       uint8 = 32
	unit265SPS       uint8 = 33
	unit265PPS       uint8 = 34
	unit265AUD       uint8 = 35
	unit265PrefixSEI uint8 = 39

	// Section 7.4.2.4.4 of H.265 also starts an access unit at types 41 to
	// 44, which are reserved, and 48 to 55, which are unspecified.
	unit265FirstReserved    uint8 = 41
	unit265LastReserved     uint8 = 44
	unit265FirstUnspecified uint8 = 48
	unit265LastUnspecified  uint8 = 55

	// unit265Unknown is the type given to a unit too short to have a two-byte
	// header. It is no type H.265 defines, so nothing acts on it.
	unit265Unknown uint8 = 0xFF
)

// The masks that read a unit's type out of its header.
const (
	unitTypeMask    = 0x1F
	unit265TypeMask = 0x3F
)

// grammar is what one codec's NAL unit headers mean to the assembler: which
// unit is a picture, which one a decoder can start on, where an access unit
// begins, and which units are parameter sets to replay.
type grammar struct {
	codec Codec
}

// parameterSlots is the most parameter sets a codec has: VPS, SPS and PPS.
const parameterSlots = 3

// unitType is the unit's nal_unit_type.
func (g grammar) unitType(unit []byte) uint8 {
	if g.codec == CodecH265 {
		const header = 2

		if len(unit) < header {
			return unit265Unknown
		}

		return unit[0] >> 1 & unit265TypeMask
	}

	if len(unit) == 0 {
		return 0
	}

	return unit[0] & unitTypeMask
}

// isPicture reports whether a unit of this type is part of a coded picture,
// meaning a VCL unit. One access unit holds the VCL units of exactly one
// picture.
func (g grammar) isPicture(kind uint8) bool {
	if g.codec == CodecH265 {
		return kind <= unit265LastVCL
	}

	return kind >= unitNonIDR && kind <= unitIDR
}

// isKeyframe reports whether a decoder can start on a picture of this type:
// an IDR picture in H.264, any IRAP picture in H.265.
func (g grammar) isKeyframe(kind uint8) bool {
	if g.codec == CodecH265 {
		return kind >= unit265FirstIRAP && kind <= unit265LastIRAP
	}

	return kind == unitIDR
}

// sps is the type of the sequence parameter set, which tells whether an access
// unit already carries its parameter sets.
func (g grammar) sps() uint8 {
	if g.codec == CodecH265 {
		return unit265SPS
	}

	return unitSPS
}

// parameterSlot is where a parameter set of this type is kept, in the order a
// decoder needs them, and -1 for a unit that is not one.
func (g grammar) parameterSlot(kind uint8) int {
	if g.codec == CodecH265 {
		switch kind {
		case unit265VPS:
			return 0
		case unit265SPS:
			return 1
		case unit265PPS:
			return 2 //nolint:mnd // the third slot.
		}

		return -1
	}

	switch kind {
	case unitSPS:
		return 0
	case unitPPS:
		return 1
	}

	return -1
}

// opensAccessUnit reports whether this unit can only be the beginning of an
// access unit, whatever stands in front of it.
//
// It is the boundary rule of starts without the "a picture is already being
// assembled" guard, so a stream that was dropped mid-picture rejoins at exactly
// the points the assembler would have cut at anyway. One rule and not two.
func (g grammar) opensAccessUnit(kind uint8, unit []byte) bool {
	if g.codec == CodecH265 {
		switch {
		case kind == unit265VPS, kind == unit265SPS, kind == unit265PPS,
			kind == unit265AUD, kind == unit265PrefixSEI,
			kind >= unit265FirstReserved && kind <= unit265LastReserved,
			kind >= unit265FirstUnspecified && kind <= unit265LastUnspecified:
			return true
		default:
			return g.isPicture(kind) && firstSliceOfAPicture265(unit)
		}
	}

	switch kind {
	case unitSPS, unitPPS, unitSEI, unitAUD:
		return true
	default:
		return g.isPicture(kind) && firstSliceOfAPicture(unit)
	}
}

// firstSliceOfAPicture reads first_mb_in_slice, the leading ue(v) of every
// H.264 slice header, and reports whether it is zero.
//
// A unit too short to hold one is treated as a boundary. The alternative is
// gluing a malformed slice onto the picture in front of it, and a decoder reads
// that as one picture with a syntax error rather than as one bad slice.
func firstSliceOfAPicture(unit []byte) bool {
	const headerAndFirstBit = 2

	if len(unit) < headerAndFirstBit {
		return true
	}

	// The slice header starts at the bit after the one-byte NAL header, and
	// ue(v) is a run of zero bits, a one bit, then that many value bits. Zero
	// is the single bit 1, so the first bit decides it.
	return unit[1]&0x80 != 0
}

// firstSliceOfAPicture265 reads first_slice_segment_in_pic_flag, the first bit
// of every H.265 slice segment header, which is set on the first slice of a
// picture and nowhere else. A unit too short to hold it is a boundary, for the
// reason firstSliceOfAPicture gives.
func firstSliceOfAPicture265(unit []byte) bool {
	const headerAndFirstBit = 3

	if len(unit) < headerAndFirstBit {
		return true
	}

	return unit[2]&0x80 != 0
}
