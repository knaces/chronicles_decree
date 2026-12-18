package sillytavern

import (
	"bytes"
	"compress/zlib"
	"encoding/base64"
	"encoding/binary"
	"fmt"
	"hash/crc32"
	"io"
	"strings"

	"chronicles-decree/server/internal/apperr"
)

var pngSignature = []byte{0x89, 'P', 'N', 'G', 0x0d, 0x0a, 0x1a, 0x0a}

func isPNG(raw []byte) bool {
	return len(raw) >= len(pngSignature) && bytes.Equal(raw[:len(pngSignature)], pngSignature)
}

// extractPNGCharacterJSON walks the PNG chunk stream, validates bounds, CRC32
// IEEE, and IEND presence, then decodes the preferred ccv3 or chara text chunk
// (base64 JSON) into raw JSON bytes.
func extractPNGCharacterJSON(raw []byte) ([]byte, error) {
	if !isPNG(raw) {
		return nil, apperr.Validation("invalid PNG", "missing PNG signature")
	}
	if len(raw) > MaxInputBytes {
		return nil, apperr.Validation("PNG is too large", fmt.Sprintf("input exceeds %d bytes", MaxInputBytes))
	}
	var (
		ccv3Text  []byte
		charaText []byte
		haveCCV3  bool
		haveChara bool
		sawIEND   bool
		totalText = 0
	)
	pos := len(pngSignature)
	for pos < len(raw) {
		if len(raw)-pos < 12 {
			return nil, apperr.Validation("invalid PNG", "truncated chunk header")
		}
		length := binary.BigEndian.Uint32(raw[pos : pos+4])
		if int64(length) > int64(len(raw)) || int64(length) > int64(MaxInputBytes) {
			return nil, apperr.Validation("invalid PNG", "chunk length exceeds bounds")
		}
		typ := raw[pos+4 : pos+8]
		if !validChunkType(typ) {
			return nil, apperr.Validation("invalid PNG", "chunk type must be four ASCII letters")
		}
		dataStart := pos + 8
		crcStart := dataStart + int(length)
		next := crcStart + 4
		if next > len(raw) {
			return nil, apperr.Validation("invalid PNG", "truncated chunk data")
		}
		data := raw[dataStart:crcStart]
		wantCRC := binary.BigEndian.Uint32(raw[crcStart:next])
		hash := crc32.NewIEEE()
		_, _ = hash.Write(typ)
		_, _ = hash.Write(data)
		if hash.Sum32() != wantCRC {
			return nil, apperr.Validation("invalid PNG", "chunk CRC mismatch")
		}
		switch string(typ) {
		case "tEXt", "iTXt", "zTXt":
			keyword, text, err := parsePNGTextChunk(string(typ), data)
			if err != nil {
				return nil, err
			}
			totalText += len(text)
			if totalText > MaxInputBytes {
				return nil, apperr.Validation("PNG text data is too large",
					fmt.Sprintf("text exceeds %d bytes", MaxInputBytes))
			}
			switch strings.ToLower(strings.TrimSpace(keyword)) {
			case "ccv3":
				ccv3Text = append(ccv3Text[:0], text...)
				haveCCV3 = true
			case "chara":
				charaText = append(charaText[:0], text...)
				haveChara = true
			}
		case "IEND":
			sawIEND = true
		}
		pos = next
		if sawIEND {
			if pos != len(raw) {
				return nil, apperr.Validation("invalid PNG", "trailing data after IEND")
			}
			break
		}
	}
	if !sawIEND {
		return nil, apperr.Validation("invalid PNG", "missing IEND chunk")
	}
	var encoded string
	switch {
	case haveCCV3:
		encoded = string(ccv3Text)
	case haveChara:
		encoded = string(charaText)
	default:
		return nil, apperr.Validation("PNG has no SillyTavern character text chunk",
			"expected a tEXt/iTXt/zTXt chunk with keyword ccv3 or chara")
	}
	decoded, err := decodeChunkBase64(encoded)
	if err != nil {
		return nil, err
	}
	return decoded, nil
}

func validChunkType(typ []byte) bool {
	if len(typ) != 4 {
		return false
	}
	for _, b := range typ {
		if !((b >= 'A' && b <= 'Z') || (b >= 'a' && b <= 'z')) {
			return false
		}
	}
	return true
}

func parsePNGTextChunk(typ string, data []byte) (keyword string, text []byte, err error) {
	nul := bytes.IndexByte(data, 0)
	if nul <= 0 {
		return "", nil, apperr.Validation("invalid PNG text chunk", "missing keyword separator")
	}
	keyword = string(data[:nul])
	rest := data[nul+1:]
	switch typ {
	case "tEXt":
		return keyword, append([]byte(nil), rest...), nil
	case "zTXt":
		if len(rest) < 1 {
			return "", nil, apperr.Validation("invalid PNG zTXt chunk", "missing compression method")
		}
		method := rest[0]
		if method != 0 {
			return "", nil, apperr.Validation("invalid PNG zTXt chunk", fmt.Sprintf("unsupported compression method %d", method))
		}
		inflated, err := inflatePNGText(rest[1:])
		if err != nil {
			return "", nil, err
		}
		return keyword, inflated, nil
	case "iTXt":
		if len(rest) < 2 {
			return "", nil, apperr.Validation("invalid PNG iTXt chunk", "missing compression flag or method")
		}
		flag, method := rest[0], rest[1]
		if flag != 0 && flag != 1 {
			return "", nil, apperr.Validation("invalid PNG iTXt chunk", fmt.Sprintf("invalid compression flag %d", flag))
		}
		if method != 0 {
			return "", nil, apperr.Validation("invalid PNG iTXt chunk", fmt.Sprintf("unsupported compression method %d", method))
		}
		rest = rest[2:]
		langEnd := bytes.IndexByte(rest, 0)
		if langEnd < 0 {
			return "", nil, apperr.Validation("invalid PNG iTXt chunk", "missing language tag separator")
		}
		rest = rest[langEnd+1:]
		translatedEnd := bytes.IndexByte(rest, 0)
		if translatedEnd < 0 {
			return "", nil, apperr.Validation("invalid PNG iTXt chunk", "missing translated keyword separator")
		}
		textBytes := rest[translatedEnd+1:]
		if flag == 1 {
			inflated, err := inflatePNGText(textBytes)
			if err != nil {
				return "", nil, err
			}
			return keyword, inflated, nil
		}
		return keyword, append([]byte(nil), textBytes...), nil
	default:
		return "", nil, apperr.Validation("invalid PNG text chunk", "unsupported chunk type")
	}
}

func inflatePNGText(data []byte) ([]byte, error) {
	reader, err := zlib.NewReader(bytes.NewReader(data))
	if err != nil {
		return nil, apperr.Validation("invalid PNG compressed text chunk", err.Error())
	}
	defer reader.Close()
	out, err := io.ReadAll(io.LimitReader(reader, int64(MaxInputBytes)+1))
	if err != nil {
		return nil, apperr.Validation("invalid PNG compressed text chunk", err.Error())
	}
	if len(out) > MaxInputBytes {
		return nil, apperr.Validation("PNG text data is too large",
			fmt.Sprintf("text exceeds %d bytes", MaxInputBytes))
	}
	return out, nil
}

func decodeChunkBase64(encoded string) ([]byte, error) {
	cleaned := strings.Map(func(r rune) rune {
		switch r {
		case ' ', '\t', '\r', '\n':
			return -1
		}
		return r
	}, encoded)
	if cleaned == "" {
		return nil, apperr.Validation("invalid PNG character data", "text chunk is empty")
	}
	decoded, err := base64.StdEncoding.DecodeString(cleaned)
	if err != nil {
		decoded, err = base64.RawStdEncoding.DecodeString(cleaned)
	}
	if err != nil {
		return nil, apperr.Validation("invalid PNG character data", "base64 decode failed: "+err.Error())
	}
	return decoded, nil
}
