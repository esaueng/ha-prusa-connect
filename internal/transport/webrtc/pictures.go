package webrtc

import (
	"io"
	"log/slog"
)

// accessUnitCeiling bounds one assembled access unit, the way unitCeiling
// bounds one NAL unit.
//
// The two are the same number because the reason is the same one. A 1080p
// keyframe from the cameras this product meets is under 200 KiB, so 4 MiB is
// two orders of margin over the largest legitimate picture; and unitCeiling
// alone bounds nothing here, because a device decides where an access unit
// ends. A device that sends legal units and never ends a picture would
// otherwise spend the host's memory a NAL unit at a time, per viewer.
const accessUnitCeiling = unitCeiling

// pictures groups the NAL units of an elementary stream into access units.
//
// One access unit is one coded picture, and one sample is one access unit. The
// grouping is what puts the RTP marker bit on the last packet of a frame rather
// than on the last packet of a NAL unit, which is how a decoder knows a picture
// is complete.
//
// Nothing before the first keyframe is emitted: an IDR picture in H.264, an IRAP
// picture in H.265. A viewer who joins in the middle of
// a group of pictures has no reference frame, so the alternative to waiting is
// a browser rendering artefacts until the next keyframe arrives.
type pictures struct {
	source  *units
	grammar grammar

	// parameters is the most recent parameter set of each kind, replayed in
	// front of the first emitted access unit: the SPS and PPS of H.264, the
	// VPS, SPS and PPS of H.265. A camera that sends them once at the top of
	// the stream would otherwise give a viewer who joined later a keyframe no
	// decoder can configure itself from.
	parameters [parameterSlots][]byte

	pending  []byte
	hasSlice bool
	seenKey  bool
	opened   bool

	// dropping is set when an access unit passed the ceiling. Every unit after
	// it is discarded until one arrives that can only begin an access unit,
	// which is how the assembler rejoins the stream at a boundary rather than
	// gluing the tail of a picture it threw away onto the front of the next
	// one. A decoder reads that splice as one picture with a syntax error.
	dropping bool

	// reported keeps the warning to one per stream. A device that overruns the
	// ceiling once overruns it every ceiling's worth of bytes after that, and a
	// line per overrun is the same memory attack against the log.
	reported bool

	log *slog.Logger

	// ceiling is what an access unit may not pass. It is a field so a test can
	// set a small one, as newUnitsWithLimit allows for one unit.
	ceiling int
}

func newPictures(source io.Reader, codec Codec) *pictures {
	return newPicturesWithCeiling(source, codec, accessUnitCeiling)
}

// newPicturesWithCeiling is newPictures with the bound stated. The unit reader
// underneath takes the same number, because a bound on the picture that a
// single unit could pass on its own is not a bound.
func newPicturesWithCeiling(source io.Reader, codec Codec, ceiling int) *pictures {
	return &pictures{
		source:  newUnitsWithLimit(source, ceiling),
		grammar: grammar{codec: codec},
		ceiling: ceiling,
	}
}

// withLog gives the assembler somewhere to report a device that overran the
// access unit ceiling. It is separate from the constructor because a caller
// that has no logger is the common case in a test.
func (p *pictures) withLog(log *slog.Logger) *pictures {
	p.log = log

	return p
}

// next returns the next access unit, Annex-B framed with four-byte start codes.
// It reports io.EOF when the camera stream ends.
func (p *pictures) next() ([]byte, error) {
	for {
		unit, err := p.source.next()
		if err != nil {
			if err == io.EOF { //nolint:errorlint // the splitter returns io.EOF itself.
				if done := p.flush(); done != nil {
					return done, nil
				}
			}

			return nil, err
		}

		kind := p.grammar.unitType(unit)

		if p.dropping {
			if !p.grammar.opensAccessUnit(kind, unit) {
				// A parameter set is still worth keeping, because it is what
				// configures the decoder for the picture this stream
				// resynchronises on.
				p.remember(kind, unit)

				continue
			}

			p.dropping = false
		}

		if !p.starts(kind, unit) {
			p.remember(kind, unit)
			p.append(unit)

			continue
		}

		// The access unit in hand is flushed first and this unit remembered after. A
		// parameter set that opens the next access unit can replace the one
		// the flushed picture was coded with, and the replay in front of that
		// picture has to be the set it was coded with.
		done := p.flush()
		p.remember(kind, unit)
		p.append(unit)

		if done != nil {
			return done, nil
		}
	}
}

// starts reports whether this unit begins a new access unit. H.264 section
// 7.4.1.2.4 and H.265 section 7.4.2.4.4: a picture ends at the next parameter
// set, delimiter, prefix SEI, or the first slice of the picture that follows.
//
// A picture is not one slice. x264 at its faster presets emits seven slices per
// picture, and a UniFi camera sends three per H.265 picture. A rule that
// started a new access unit at every slice would mark the end of a picture
// several times for one frame and advance the RTP clock as many times as fast.
// The first field of the slice header separates the two: first_mb_in_slice is
// zero, and first_slice_segment_in_pic_flag is set, on the first slice of a
// picture and nowhere else.
func (p *pictures) starts(kind uint8, unit []byte) bool {
	return p.hasSlice && p.grammar.opensAccessUnit(kind, unit)
}

// remember keeps the parameter sets, which are replayed for a viewer who joined
// after they went by.
func (p *pictures) remember(kind uint8, unit []byte) {
	if slot := p.grammar.parameterSlot(kind); slot >= 0 {
		p.parameters[slot] = append(p.parameters[slot][:0], unit...)
	}
}

// append adds one unit to the access unit being assembled, unless that unit is
// what carries the access unit past the ceiling.
//
// The keyframe is noted here rather than when the unit is read, because the
// access unit before it is flushed in between. Noting it earlier would emit the
// picture in front of the keyframe, which is the picture with no reference.
func (p *pictures) append(unit []byte) {
	if len(p.pending)+longStartCode+len(unit) > p.ceiling {
		p.discard(len(unit))

		return
	}

	kind := p.grammar.unitType(unit)

	if p.grammar.isPicture(kind) {
		p.hasSlice = true
	}

	if p.grammar.isKeyframe(kind) {
		p.seenKey = true
	}

	p.pending = appendUnit(p.pending, unit)
}

// discard throws away the access unit being assembled and puts the assembler
// into resynchronisation.
//
// Dropping is chosen over ending the view because the two failures are not
// equal. A device that glitches for one picture costs a viewer a freeze until
// the next keyframe and then carries on; ending the session would turn that
// same glitch into a lost view and a reconnect, and a device that can be made
// to glitch on demand would then be a way to end anybody's view. Dropping is
// also the bound: a stream that never recovers holds nothing, because every
// unit after this one is discarded on arrival.
//
// Nothing partial is emitted. The bytes held are the front of a picture whose
// end never came, and half a picture handed to a decoder as a whole one is a
// picture with a syntax error. seenKey goes with them, so nothing is emitted at
// all until the next keyframe: the pictures after a dropped one reference a
// picture this viewer never received.
func (p *pictures) discard(refused int) {
	if p.log != nil && !p.reported {
		p.reported = true
		p.log.Warn("a camera overran the access unit ceiling and its picture was dropped",
			"held", len(p.pending), "unit", refused, "ceiling", p.ceiling)
	}

	p.pending = nil
	p.hasSlice = false
	p.seenKey = false
	p.dropping = true
}

// flush returns the assembled access unit, or nothing when there is nothing a
// decoder could use yet.
func (p *pictures) flush() []byte {
	assembled := p.pending
	held := p.hasSlice

	p.pending = nil
	p.hasSlice = false

	if !held || !p.seenKey {
		return nil
	}

	if !p.opened {
		p.opened = true
		assembled = p.lead(assembled)
	}

	return assembled
}

// lead puts the parameter sets in front of the first access unit a viewer sees,
// unless it already carries every one of them.
//
// A keyframe that repeats only some sets is the case this guards. A camera that
// sends the SPS again in front of an IDR but sent the VPS and PPS only once, at
// the start of the stream, leaves a decoder that joined after them with an SPS
// and nothing to read the slices by. All sets are put in front, in the order a
// decoder needs them, and the ones the access unit repeats stay where they are:
// a parameter set sent again with the same content changes nothing.
func (p *pictures) lead(assembled []byte) []byte {
	size := 0
	for _, set := range p.parameters {
		if len(set) > 0 {
			size += longStartCode + len(set)
		}
	}

	if size == 0 || p.carriesAll(assembled) {
		return assembled
	}

	lead := make([]byte, 0, size+len(assembled))

	for _, set := range p.parameters {
		if len(set) > 0 {
			lead = appendUnit(lead, set)
		}
	}

	return append(lead, assembled...)
}

// carriesAll reports whether an assembled access unit already holds every
// parameter set this stream has sent.
func (p *pictures) carriesAll(assembled []byte) bool {
	var held [len(p.parameters)]bool

	for at := 0; at < len(assembled); {
		found, width, ok := startCode(assembled, at)
		if !ok {
			break
		}

		body := found + width
		if body < len(assembled) {
			if slot := p.grammar.parameterSlot(p.grammar.unitType(assembled[body:])); slot >= 0 {
				held[slot] = true
			}
		}

		at = body
	}

	for slot, set := range p.parameters {
		if len(set) > 0 && !held[slot] {
			return false
		}
	}

	return true
}

// appendUnit writes one NAL unit with a four-byte start code. Four rather than
// three because it is what every payloader and every decoder accepts, and the
// three-byte form saves one byte per unit.
func appendUnit(dst []byte, unit []byte) []byte {
	dst = append(dst, 0, 0, 0, 1)

	return append(dst, unit...)
}
