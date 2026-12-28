package media

import (
	"bytes"
	"encoding/binary"
	"image"
	_ "image/gif"  // reads the size of GIF files
	_ "image/jpeg" // and of JPEG files
	_ "image/png"  // and of PNG files
)

// ImageSize reads width and height from the start of a picture file; 0, 0 when
// they cannot be read.
func ImageSize(data []byte) (width, height int) {
	if mime, _ := DetectImageMIME(data); mime == MIMEWEBP {
		return webpSize(data)
	}
	config, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil {
		return 0, 0
	}
	return config.Width, config.Height
}

// webpSize reads the first chunk of a WebP file, which the standard library
// does not know: RIFF, size, WEBP, chunk name, chunk size, then its data.
func webpSize(data []byte) (width, height int) {
	if len(data) < 30 {
		return 0, 0
	}
	body := data[20:]
	switch string(data[12:16]) {
	case "VP8 ": // frame tag, start code 9d 01 2a, then 14 bits each
		if body[3] != 0x9d || body[4] != 0x01 || body[5] != 0x2a {
			return 0, 0
		}
		return int(binary.LittleEndian.Uint16(body[6:]) & 0x3fff), int(binary.LittleEndian.Uint16(body[8:]) & 0x3fff)
	case "VP8L": // signature 2f, then 14 bits each, less one
		if body[0] != 0x2f {
			return 0, 0
		}
		bits := binary.LittleEndian.Uint32(body[1:])
		return int(bits&0x3fff) + 1, int(bits>>14&0x3fff) + 1
	case "VP8X": // flags, then 24 bits each, less one
		return int(binary.LittleEndian.Uint32(body[4:])&0xffffff) + 1, int(binary.LittleEndian.Uint32(body[6:])>>8) + 1
	}
	return 0, 0
}
