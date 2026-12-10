package rtsp

import (
	"encoding/base64"
	"fmt"
	"maps"
	"strconv"
	"strings"

	"github.com/prusa3d/prusa-connect/sdk/cameraapi"
)

// codec is a video codec this driver reads.
type codec uint32

// The codecs. The zero value is none, and it is what a camera that has never
// been described holds.
const (
	codecNone codec = iota
	codecH264
	codecH265
)

// String is the codec's name as a person reads it.
func (c codec) String() string {
	switch c {
	case codecH264:
		return "H.264"
	case codecH265:
		return "H.265"
	case codecNone:
	}

	return "no codec"
}

// codecOf is the codec a format asks for, and codecNone for a format that is
// not a video stream this driver emits.
func codecOf(format cameraapi.Format) codec {
	switch format { //nolint:exhaustive // every other format is no codec of this driver.
	case cameraapi.FormatH264AnnexB:
		return codecH264
	case cameraapi.FormatH265AnnexB:
		return codecH265
	default:
		return codecNone
	}
}

// codecNamed reads an rtpmap encoding name.
func codecNamed(name string) codec {
	switch strings.ToUpper(name) {
	case "H264":
		return codecH264
	case "H265":
		return codecH265
	}

	return codecNone
}

// describe is what the SDP says about the video track.
type describe struct {
	control    string
	payload    uint8
	codec      codec
	parameters [][]byte
}

// section is one m=video section as it is read.
type section struct {
	payload   int64
	name      string
	control   string
	fmtp      map[string]string
	encrypted bool
}

// readSDP finds the first H.264 or H.265 video track in a DESCRIBE answer. A
// session with no such track is refused here, before the first frame, and so is
// a track whose media is encrypted.
func readSDP(body []byte) (describe, error) {
	var (
		sections  []*section
		current   *section
		inMedia   bool
		encrypted bool
	)

	for line := range strings.SplitSeq(string(body), "\n") {
		line = strings.TrimRight(line, "\r")

		switch {
		case strings.HasPrefix(line, "m="):
			inMedia = true
			current = nil

			if strings.HasPrefix(line, "m=video") {
				current = &section{payload: firstFormat(line), fmtp: map[string]string{}}
				sections = append(sections, current)
			}
		case strings.HasPrefix(line, "a=crypto:"):
			// RFC 4568 keys at the session level apply to every section.
			if !inMedia {
				encrypted = true
			} else if current != nil {
				current.encrypted = true
			}
		case current == nil:
			continue
		default:
			current.read(line)
		}
	}

	return choose(sections, encrypted)
}

// read takes one attribute line of the section.
func (s *section) read(line string) {
	switch {
	case strings.HasPrefix(line, "a=control:"):
		s.control = strings.TrimPrefix(line, "a=control:")
	case strings.HasPrefix(line, "a=rtpmap:"):
		if name, at := rtpmap(line); at == s.payload {
			s.name = name
		}
	case strings.HasPrefix(line, "a=fmtp:"):
		if at, values := fmtp(line); at == s.payload || at < 0 {
			maps.Copy(s.fmtp, values)
		}
	}
}

// choose picks the first section this driver reads.
func choose(sections []*section, encrypted bool) (describe, error) {
	if len(sections) == 0 {
		return describe{}, fmt.Errorf("%w: it describes no video at all", ErrNoVideo)
	}

	var other []string

	for _, candidate := range sections {
		kind := candidate.codec()
		if kind == codecNone {
			other = append(other, candidate.named())

			continue
		}

		if encrypted || candidate.encrypted {
			return describe{}, fmt.Errorf("%w: its %s track carries a=crypto keys", ErrEncrypted, kind)
		}

		return candidate.describe(kind)
	}

	return describe{}, fmt.Errorf("%w: it describes %s", ErrNoVideo, strings.Join(other, " and "))
}

// named is how an error names the section's codec. The name is the device's
// own, so it is bounded.
func (s *section) named() string {
	if s.name == "" {
		return "payload type " + strconv.FormatInt(s.payload, 10)
	}

	return echoValue(s.name)
}

// codec is the section's codec. A dynamic payload type with no rtpmap is read
// as H.264, which is what every camera this driver met before H.265 meant by
// it.
func (s *section) codec() codec {
	if s.payload < 0 {
		return codecNone
	}

	if s.name == "" {
		if s.payload >= firstDynamic {
			return codecH264
		}

		return codecNone
	}

	return codecNamed(s.name)
}

// describe renders the section, refusing an H.265 session this driver cannot
// put back in decoding order.
func (s *section) describe(kind codec) (describe, error) {
	found := describe{
		control: s.control,
		payload: uint8(s.payload), //nolint:gosec // firstFormat bounds it to 0..127.
		codec:   kind,
	}

	switch kind {
	case codecH264:
		found.parameters = sets(s.fmtp["sprop-parameter-sets"])
	case codecH265:
		if diff := s.fmtp["sprop-max-don-diff"]; diff != "" && diff != "0" {
			return describe{}, fmt.Errorf("%w: its H.265 track sends units out of decoding order "+
				"(sprop-max-don-diff=%s)", ErrNoVideo, echoValue(diff))
		}

		for _, key := range []string{"sprop-vps", "sprop-sps", "sprop-pps"} {
			found.parameters = append(found.parameters, sets(s.fmtp[key])...)
		}
	case codecNone:
	}

	return found, nil
}

// firstDynamic is the first dynamic RTP payload type, RFC 3551 section 3.
const firstDynamic = 96

// firstFormat reads the first payload type off an m= line.
func firstFormat(line string) int64 {
	fields := strings.Fields(line)
	if len(fields) < 4 || !strings.HasPrefix(line, "m=video") {
		return -1
	}

	at, err := strconv.ParseInt(fields[3], 10, 16)
	if err != nil || at < 0 || at > 127 {
		return -1
	}

	return at
}

// rtpmap reads the encoding name and the payload type it belongs to.
func rtpmap(line string) (string, int64) {
	rest := strings.TrimPrefix(line, "a=rtpmap:")

	number, encoding, found := strings.Cut(rest, " ")
	if !found {
		return "", -1
	}

	at, err := strconv.ParseInt(strings.TrimSpace(number), 10, 16)
	if err != nil {
		return "", -1
	}

	name, _, _ := strings.Cut(encoding, "/")

	return strings.TrimSpace(name), at
}

// fmtp reads the payload type and the parameters of an fmtp line. The keys are
// lowercase. A line whose payload type does not parse reports -1.
func fmtp(line string) (int64, map[string]string) {
	number, rest, found := strings.Cut(strings.TrimPrefix(line, "a=fmtp:"), " ")
	if !found {
		return -1, nil
	}

	at, err := strconv.ParseInt(strings.TrimSpace(number), 10, 16)
	if err != nil {
		at = -1
	}

	values := map[string]string{}

	for pair := range strings.SplitSeq(rest, ";") {
		key, value, split := strings.Cut(strings.TrimSpace(pair), "=")
		if split {
			values[strings.ToLower(strings.TrimSpace(key))] = strings.TrimSpace(value)
		}
	}

	return at, values
}

// sets decodes a comma-separated list of base64 parameter sets: the SPS and
// PPS of H.264, or one of the VPS, SPS and PPS lists of H.265. A decoder needs
// them before a keyframe.
func sets(value string) [][]byte {
	if value == "" {
		return nil
	}

	var decoded [][]byte

	for encoded := range strings.SplitSeq(value, ",") {
		set, err := base64.StdEncoding.DecodeString(strings.TrimSpace(encoded))
		if err != nil || len(set) == 0 {
			continue
		}

		decoded = append(decoded, set)
	}

	return decoded
}

// echoValue bounds a device-chosen value before it goes into an error.
func echoValue(value string) string {
	const most = 16

	if len(value) > most {
		return value[:most] + "..."
	}

	return value
}
