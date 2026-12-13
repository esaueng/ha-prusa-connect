package gcodemeta

import (
	"encoding/binary"
	"errors"
	"fmt"
	"io"
)

const (
	compressHeatshrink11 = 2
	compressHeatshrink12 = 3
	heatshrinkWindow11   = 11
	heatshrinkWindow12   = 12
	encodingRaw          = 0
	encodingMeatPack     = 1
	encodingWithComments = 2
)

// binaryGCode streams decoded G-code to the same line scanner as a text file.
type binaryGCode struct {
	file     io.Reader
	checksum int64
	first    *blockHeader
	text     []byte
}

func (r *binaryGCode) Read(dst []byte) (int, error) {
	for len(r.text) == 0 {
		var block blockHeader
		if r.first != nil {
			block, r.first = *r.first, nil
		} else if err := binary.Read(r.file, binary.LittleEndian, &block); err != nil {
			return 0, err
		}

		if block.Type != blockGCode {
			return 0, fmt.Errorf("unexpected block type %d in the G-code body", block.Type)
		}

		text, err := r.readBlock(block)
		if err != nil {
			return 0, fmt.Errorf("reading a G-code block: %w", err)
		}

		r.text = text
	}

	read := copy(dst, r.text)
	r.text = r.text[read:]

	return read, nil
}

func (r *binaryGCode) readBlock(block blockHeader) ([]byte, error) {
	packed, err := block.packedSize(r.file)
	if err != nil {
		return nil, err
	}

	if packed > maxBlockBytes || block.Size > maxBlockBytes {
		return nil, errors.New("a G-code block is too large")
	}

	var encoding uint16
	if err = binary.Read(r.file, binary.LittleEndian, &encoding); err != nil {
		return nil, err
	}

	data := make([]byte, packed)
	if _, err = io.ReadFull(r.file, data); err != nil {
		return nil, err
	}

	if _, err = io.CopyN(io.Discard, r.file, r.checksum); err != nil {
		return nil, err
	}

	var raw []byte
	switch block.Compression {
	case compressHeatshrink11:
		raw = unheatshrink(data, int(block.Size), heatshrinkWindow11)
	case compressHeatshrink12:
		raw = unheatshrink(data, int(block.Size), heatshrinkWindow12)
	default:
		raw, _ = unpacked(block.Compression, data, int64(block.Size)+1)
	}

	if raw == nil || len(raw) != int(block.Size) {
		return nil, errors.New("a G-code block did not decompress to its declared size")
	}

	switch encoding {
	case encodingRaw:
		return raw, nil
	case encodingMeatPack, encodingWithComments:
		if text := unmeatpack(raw); text != nil {
			return text, nil
		}
	}

	return nil, fmt.Errorf("a G-code block with encoding %d could not be decoded", encoding)
}

const (
	byteBits = 8
	byteMask = 1<<byteBits - 1
)

type bitReader struct {
	data []byte
	bit  int
}

func (r *bitReader) read(width int) int {
	if r.bit+width > byteBits*len(r.data) {
		return -1
	}

	value := 0
	for range width {
		value = value<<1 | int(r.data[r.bit/byteBits]>>(byteBits-1-r.bit%byteBits)&1)
		r.bit++
	}

	return value
}

// unheatshrink reads libbgcode's literal bytes and sliding-window references.
func unheatshrink(data []byte, size, window int) []byte {
	const lookahead = 4

	input := bitReader{data: data}
	out := make([]byte, size)
	for at := 0; at < size; {
		switch input.read(1) {
		case 1:
			value := input.read(byteBits)
			if value < 0 {
				return nil
			}

			out[at] = byte(value & byteMask)
			at++
		case 0:
			distance, count := input.read(window)+1, input.read(lookahead)+1
			if distance == 0 || count == 0 || at+count > size {
				return nil
			}

			for range count {
				// The window starts with zero bytes.
				if at >= distance {
					out[at] = out[at-distance]
				}

				at++
			}
		default:
			return nil
		}
	}

	if input.bit+byteBits-1 < byteBits*len(data) {
		return nil
	}

	return out
}

const (
	meatpackSignal  = 0xff
	meatpackEscape  = 0x0f
	meatpackSpaces  = "0123456789. \nGX"
	meatpackNoSpace = "0123456789.E\nGX"
	meatpackNewline = 12

	meatpackEnablePacking   = 0xfb
	meatpackDisablePacking  = 0xfa
	meatpackReset           = 0xf9
	meatpackEnableNoSpaces  = 0xf7
	meatpackDisableNoSpaces = 0xf6
)

type meatpack struct {
	packing bool
	table   string
}

func (m *meatpack) command(command byte) {
	switch command {
	case meatpackEnablePacking:
		m.packing = true
	case meatpackDisablePacking:
		m.packing = false
	case meatpackReset:
		m.packing, m.table = false, meatpackSpaces
	case meatpackEnableNoSpaces:
		m.table = meatpackNoSpace
	case meatpackDisableNoSpaces:
		m.table = meatpackSpaces
	}
}

// unmeatpack expands each packed byte low nibble first. An escape nibble
// takes the next literal byte. Each libbgcode block starts its own stream.
func unmeatpack(data []byte) []byte {
	const nibbleBits = 4
	const charsPerPair = 2

	text := make([]byte, 0, charsPerPair*len(data))
	state := meatpack{table: meatpackSpaces}

	for at := 0; at < len(data); {
		value := data[at]
		at++

		if value == meatpackSignal && at < len(data) && data[at] == meatpackSignal {
			if at+1 == len(data) {
				return nil
			}

			state.command(data[at+1])
			at += 2

			continue
		}

		if !state.packing {
			text = append(text, value)

			continue
		}

		low := value & meatpackEscape
		if low == meatpackNewline {
			text = append(text, '\n')

			continue
		}

		for _, half := range [charsPerPair]byte{low, value >> nibbleBits} {
			if half == meatpackEscape {
				if at == len(data) {
					return nil
				}

				text = append(text, data[at])
				at++

				continue
			}

			text = append(text, state.table[half])
		}
	}

	return text
}
