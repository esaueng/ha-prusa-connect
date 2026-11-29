package thumbnails

import (
	"bufio"
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"fmt"
	"hash/crc32"
	"io"
	"strings"
)

// lineBytes is the longest base64 line PrusaSlicer writes into a comment,
// after the "; " it starts with.
const lineBytes = 78

// ErrGCode reports a G-code file the pictures cannot be written into.
var ErrGCode = errors.New("the pictures cannot be written into the G-code")

// WriteText copies a text G-code file and puts the pictures in after its
// first line, which is the one PrusaSlicer writes its name and version on.
// That is where PrusaSlicer writes its own pictures.
func WriteText(source io.Reader, into io.Writer, pictures []Picture) error {
	reader := bufio.NewReader(source)

	first, err := reader.ReadString('\n')
	if err != nil && !errors.Is(err, io.EOF) {
		return fmt.Errorf("%w: %w", ErrGCode, err)
	}

	out := bufio.NewWriter(into)

	if strings.HasPrefix(first, ";") {
		_, _ = out.WriteString(first)
		if !strings.HasSuffix(first, "\n") {
			_ = out.WriteByte('\n')
		}

		first = ""
	}

	_, _ = out.WriteString("\n")

	for _, picture := range pictures {
		writeComment(out, picture)
	}

	_, _ = out.WriteString(first)

	if _, err = io.Copy(out, reader); err != nil {
		return fmt.Errorf("%w: %w", ErrGCode, err)
	}

	return out.Flush()
}

// writeComment writes one picture as PrusaSlicer does:
//
//	; thumbnail_QOI begin 16x16 344
//	; cW9pZgAAABAAAAAQBAA...
//	; thumbnail_QOI end
//	;
//
// The number after the size is the length of the base64 text. A PNG has no
// suffix after thumbnail.
func writeComment(out *bufio.Writer, picture Picture) {
	tag := "thumbnail"
	if picture.Format != PNG {
		tag += "_" + strings.ToUpper(string(picture.Format))
	}

	text := base64.StdEncoding.EncodeToString(picture.Data)

	_, _ = fmt.Fprintf(out, ";\n; %s begin %dx%d %d\n", tag, picture.Width, picture.Height, len(text))

	for len(text) > 0 {
		line := text[:min(lineBytes, len(text))]
		text = text[len(line):]
		_, _ = fmt.Fprintf(out, "; %s\n", line)
	}

	_, _ = fmt.Fprintf(out, "; %s end\n;\n\n", tag)
}

// The layout of a binary G-code file (libbgcode, "bgcode format"): a file
// header, then blocks. A block has a header, its parameters, its data, and a
// CRC-32 of the three when the file header says so.
const (
	fileHeaderBytes    = 10
	blockHeaderBytes   = 8
	packedSizeBytes    = 4
	paramBytes         = 2
	thumbnailParams    = 6
	checksumCRC32      = 1
	blockFileMeta      = 0
	blockPrinterMeta   = 3
	blockThumbnail     = 5
	compressionNone    = 0
	maxBinaryBlockSize = 64 << 20
)

// The numbers a thumbnail block names its format by.
const (
	codePNG uint16 = iota
	codeJPG
	codeQOI
)

var formatCodes = map[Format]uint16{PNG: codePNG, JPG: codeJPG, QOI: codeQOI}

// WriteBinary copies a binary G-code file and puts the pictures in as
// thumbnail blocks after the printer metadata, where PrusaSlicer puts its
// own. A file with no printer metadata takes them after its file header.
func WriteBinary(source io.Reader, into io.Writer, pictures []Picture) error {
	header := make([]byte, fileHeaderBytes)
	if _, err := io.ReadFull(source, header); err != nil {
		return fmt.Errorf("%w: the file header: %w", ErrGCode, err)
	}

	if !bytes.Equal(header[:4], []byte("GCDE")) {
		return fmt.Errorf("%w: the file is not binary G-code", ErrGCode)
	}

	checksum := binary.LittleEndian.Uint16(header[8:]) == checksumCRC32
	out := bufio.NewWriter(into)
	_, _ = out.Write(header)

	written := false
	put := func() {
		for _, picture := range pictures {
			writeBlock(out, picture, checksum)
		}

		written = true
	}

	for {
		block, kind, err := readBlock(source, checksum)
		if errors.Is(err, io.EOF) {
			break
		}

		if err != nil {
			return err
		}

		// The file metadata and the printer metadata come first. Any other
		// block takes the pictures before it.
		if !written && kind != blockFileMeta && kind != blockPrinterMeta {
			put()
		}

		_, _ = out.Write(block)

		if !written && kind == blockPrinterMeta {
			put()
		}
	}

	if !written {
		put()
	}

	return out.Flush()
}

// readBlock reads one whole block and its type. io.EOF ends the file.
func readBlock(source io.Reader, checksum bool) ([]byte, uint16, error) {
	header := make([]byte, blockHeaderBytes)

	read, err := io.ReadFull(source, header)
	if read == 0 && (errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF)) {
		return nil, 0, io.EOF
	}

	if err != nil {
		return nil, 0, fmt.Errorf("%w: a block header: %w", ErrGCode, err)
	}

	kind := binary.LittleEndian.Uint16(header)
	compression := binary.LittleEndian.Uint16(header[2:])
	size := binary.LittleEndian.Uint32(header[4:])
	head := append(make([]byte, 0, blockHeaderBytes+packedSizeBytes), header...)

	if compression != compressionNone {
		packed := make([]byte, packedSizeBytes)
		if _, err = io.ReadFull(source, packed); err != nil {
			return nil, 0, fmt.Errorf("%w: a block size: %w", ErrGCode, err)
		}

		head = append(head, packed...)
		size = binary.LittleEndian.Uint32(packed)
	}

	params := paramBytes
	if kind == blockThumbnail {
		params = thumbnailParams
	}

	rest := int64(params) + int64(size)
	if checksum {
		rest += crc32.Size
	}

	if rest > maxBinaryBlockSize {
		return nil, 0, fmt.Errorf("%w: a block of %d bytes", ErrGCode, rest)
	}

	body := make([]byte, rest)
	if _, err = io.ReadFull(source, body); err != nil {
		return nil, 0, fmt.Errorf("%w: a block: %w", ErrGCode, err)
	}

	return append(head, body...), kind, nil
}

// writeBlock writes one picture as an uncompressed thumbnail block.
func writeBlock(out *bufio.Writer, picture Picture, checksum bool) {
	block := make([]byte, 0, blockHeaderBytes+thumbnailParams+len(picture.Data)+crc32.Size)
	block = binary.LittleEndian.AppendUint16(block, blockThumbnail)
	block = binary.LittleEndian.AppendUint16(block, compressionNone)
	block = binary.LittleEndian.AppendUint32(block, uint32(min(len(picture.Data), maxBinaryBlockSize)))
	block = binary.LittleEndian.AppendUint16(block, formatCodes[picture.Format])
	block = binary.LittleEndian.AppendUint16(block, uint16(picture.Width))  //nolint:gosec // a side is at most MaxSide
	block = binary.LittleEndian.AppendUint16(block, uint16(picture.Height)) //nolint:gosec // a side is at most MaxSide
	block = append(block, picture.Data...)

	if checksum {
		block = binary.LittleEndian.AppendUint32(block, crc32.ChecksumIEEE(block))
	}

	_, _ = out.Write(block)
}
