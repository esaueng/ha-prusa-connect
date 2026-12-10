package rtsp

import (
	"testing"

	"github.com/stretchr/testify/require"
)

// rtp265 wraps one H.265 RTP payload in a minimal RTP header.
func rtp265(payload ...byte) []byte {
	return append([]byte{0x80, 0x61, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1}, payload...)
}

// Each RFC 7798 payload shape comes out as the NAL units it carries, and a
// shape no receiver knows comes out as nothing.
func TestTheH265PayloadShapesComeOutAsAnnexB(t *testing.T) {
	t.Parallel()

	unit := []byte{1 << 1, 0x01, 0xAA, 0xBB}

	cases := map[string]struct {
		packets [][]byte
		want    []byte
	}{
		"one unit": {
			[][]byte{rtp265(unit...)},
			append([]byte{0, 0, 0, 1}, unit...),
		},
		"an aggregation packet": {
			[][]byte{rtp265(48<<1, 0x01, 0, 2, 0x40, 0x01, 0, 2, 0x42, 0x01)},
			[]byte{0, 0, 0, 1, 0x40, 0x01, 0, 0, 0, 1, 0x42, 0x01},
		},
		"a unit over three fragments": {
			[][]byte{
				rtp265(49<<1, 0x01, 0x80|19, 0x11),
				rtp265(49<<1, 0x01, 19, 0x22),
				rtp265(49<<1, 0x01, 0x40|19, 0x33),
			},
			[]byte{0, 0, 0, 1, 19 << 1, 0x01, 0x11, 0x22, 0x33},
		},
		"a fragment whose start was lost": {
			[][]byte{rtp265(49<<1, 0x01, 0x40|19, 0x33)},
			nil,
		},
		"a PACI around one unit, with a two-byte header extension": {
			// cType 1, PHSsize 2, then the extension, then the unit's body.
			[][]byte{rtp265(50<<1, 0x01, 1<<1, 2<<4, 0xEE, 0xEE, 0xAA, 0xBB)},
			[]byte{0, 0, 0, 1, 1 << 1, 0x01, 0xAA, 0xBB},
		},
		"a PACI inside a PACI": {
			[][]byte{rtp265(50<<1, 0x01, 50<<1, 0, 0xAA)},
			nil,
		},
		"an unassigned type": {
			[][]byte{rtp265(55<<1, 0x01, 0xAA)},
			nil,
		},
	}

	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			units := newH265Depacketizer(1 << 10)

			var got []byte

			for _, packet := range tc.packets {
				var err error

				got, err = units.append(got, packet)
				require.NoError(t, err)
			}

			require.Equal(t, tc.want, got)
		})
	}
}

// A device that fragments one unit past the limit is cut off, and the rest of
// that unit is dropped rather than glued onto the next one.
func TestAnH265UnitPastTheLimitIsRefused(t *testing.T) {
	t.Parallel()

	units := newH265Depacketizer(8)

	_, err := units.append(nil, rtp265(49<<1, 0x01, 0x80|19, 1, 2, 3, 4, 5, 6, 7))
	require.ErrorIs(t, err, ErrHandshake)

	out, err := units.append(nil, rtp265(49<<1, 0x01, 0x40|19, 8))
	require.NoError(t, err)
	require.Empty(t, out, "the tail of a refused unit reached the stream")
}

// A PACI that names a header extension longer than the packet is refused. The
// size is 31, its top bit in the third byte and the rest in the fourth.
func TestAPACIExtensionPastThePacketIsRefused(t *testing.T) {
	t.Parallel()

	_, err := newH265Depacketizer(1<<10).append(nil, rtp265(50<<1, 0x01, 1<<1|1, 0xF0))
	require.ErrorIs(t, err, ErrHandshake)
}
