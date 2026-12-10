package webrtc

import (
	"bytes"
	"io"
	"testing"

	"github.com/stretchr/testify/require"
)

// The H.265 unit types the cases here build, from table 7-1 of ITU-T H.265.
const (
	type265Trail     = 1
	type265IDR       = 19
	type265CRA       = 21
	type265VPS       = 32
	type265SPS       = 33
	type265PPS       = 34
	type265PrefixSEI = 39
	type265SuffixSEI = 40
)

// unit265 builds one H.265 NAL unit of a given type and body length. The first
// body byte is 0x88, which sets first_slice_segment_in_pic_flag, so a slice
// built here is the first slice of a picture.
func unit265(kind byte, size int) []byte {
	body := bytes.Repeat([]byte{0x42}, size)
	body[0] = 0x88

	return append([]byte{kind << 1, 0x01}, body...)
}

// laterSlice265 builds a slice that is not the first of its picture.
func laterSlice265(kind byte, size int) []byte {
	body := bytes.Repeat([]byte{0x42}, size)
	body[0] = 0x08

	return append([]byte{kind << 1, 0x01}, body...)
}

// A UniFi camera sends three slices per picture and its parameter sets in
// front of every keyframe. One access unit is still one picture, and a suffix
// SEI stays with the picture in front of it.
func TestAnH265AccessUnitHoldsOnePictureOfSeveralSlices(t *testing.T) {
	t.Parallel()

	stream := annexB(
		unit265(type265VPS, 4), unit265(type265SPS, 4), unit265(type265PPS, 3),
		unit265(type265IDR, 16), laterSlice265(type265IDR, 16), laterSlice265(type265IDR, 16),
		unit265(type265SuffixSEI, 2),
		unit265(type265PrefixSEI, 2), unit265(type265Trail, 8), laterSlice265(type265Trail, 8),
		unit265(type265Trail, 9),
	)

	read := newPictures(bytes.NewReader(stream), CodecH265)

	first, err := read.next()
	require.NoError(t, err)
	require.Equal(t, annexB(
		unit265(type265VPS, 4), unit265(type265SPS, 4), unit265(type265PPS, 3),
		unit265(type265IDR, 16), laterSlice265(type265IDR, 16), laterSlice265(type265IDR, 16),
		unit265(type265SuffixSEI, 2),
	), first, "the keyframe's three slices, its parameter sets and its suffix SEI are one access unit")

	second, err := read.next()
	require.NoError(t, err)
	require.Equal(t,
		annexB(unit265(type265PrefixSEI, 2), unit265(type265Trail, 8), laterSlice265(type265Trail, 8)),
		second, "a prefix SEI belongs to the picture that follows it")

	third, err := read.next()
	require.NoError(t, err)
	require.Equal(t, annexB(unit265(type265Trail, 9)), third)

	_, err = read.next()
	require.ErrorIs(t, err, io.EOF)
}

// Nothing is played before a picture a decoder can start on. In H.265 that is
// any IRAP picture, so a camera whose keyframes are CRA pictures plays too.
func TestH265PlaysFromTheFirstIRAPPictureWithItsParameterSets(t *testing.T) {
	t.Parallel()

	for name, keyframe := range map[string]byte{"IDR": type265IDR, "CRA": type265CRA} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			stream := annexB(
				unit265(type265VPS, 4), unit265(type265SPS, 4), unit265(type265PPS, 3),
				unit265(type265Trail, 5), unit265(type265Trail, 6),
				unit265(keyframe, 16),
				unit265(type265Trail, 8),
			)

			read := newPictures(bytes.NewReader(stream), CodecH265)

			first, err := read.next()
			require.NoError(t, err)
			require.Equal(t, annexB(
				unit265(type265VPS, 4), unit265(type265SPS, 4), unit265(type265PPS, 3),
				unit265(keyframe, 16),
			), first, "the first picture played is not the keyframe with its VPS, SPS and PPS in front")

			second, err := read.next()
			require.NoError(t, err)
			require.Equal(t, annexB(unit265(type265Trail, 8)), second)
		})
	}
}

// A two-byte NAL header means a TRAIL_N slice has type 0. A unit too short to
// hold a header must not be read as that slice.
func TestAnH265UnitTooShortForAHeaderIsNoPicture(t *testing.T) {
	t.Parallel()

	g := grammar{codec: CodecH265}

	require.Equal(t, unit265Unknown, g.unitType([]byte{0x00}))
	require.False(t, g.isPicture(g.unitType([]byte{0x00})))
	require.True(t, g.isPicture(g.unitType([]byte{0x00, 0x01})), "TRAIL_N, type 0, is a picture")
}

// A camera can repeat only its SPS in front of a keyframe and send the VPS and
// PPS once, at the top of the stream. A viewer who joined after those still
// needs all three, and the SPS the keyframe carries is not a sign that it
// carries the others.
func TestAKeyframeThatRepeatsOnlyItsSPSStillGetsItsVPSAndPPS(t *testing.T) {
	t.Parallel()

	stream := annexB(
		unit265(type265VPS, 4), unit265(type265SPS, 4), unit265(type265PPS, 3),
		unit265(type265Trail, 5),
		unit265(type265SPS, 4), unit265(type265IDR, 16),
	)

	first, err := newPictures(bytes.NewReader(stream), CodecH265).next()
	require.NoError(t, err)
	require.Equal(t, annexB(
		unit265(type265VPS, 4), unit265(type265SPS, 4), unit265(type265PPS, 3),
		unit265(type265SPS, 4), unit265(type265IDR, 16),
	), first, "the first keyframe went out with an SPS and no VPS or PPS, so a browser shows nothing")
}
