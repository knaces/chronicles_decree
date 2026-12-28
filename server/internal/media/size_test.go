package media

import (
	"bytes"
	"image"
	"image/gif"
	"image/jpeg"
	"image/png"
	"testing"
)

func TestImageSize(t *testing.T) {
	t.Parallel()
	encoded := func(encode func(*bytes.Buffer) error) []byte {
		var out bytes.Buffer
		if err := encode(&out); err != nil {
			t.Fatal(err)
		}
		return out.Bytes()
	}
	rgba := image.NewRGBA(image.Rect(0, 0, 300, 200))
	webp := func(chunk string, body ...byte) []byte {
		data := append([]byte("RIFF\x00\x00\x00\x00WEBP"+chunk+"\x00\x00\x00\x00"), body...)
		return append(data, make([]byte, 16)...)
	}
	for name, data := range map[string][]byte{
		"png":           encoded(func(b *bytes.Buffer) error { return png.Encode(b, rgba) }),
		"jpeg":          encoded(func(b *bytes.Buffer) error { return jpeg.Encode(b, rgba, nil) }),
		"gif":           encoded(func(b *bytes.Buffer) error { return gif.Encode(b, rgba, nil) }),
		"webp":          webp("VP8 ", 0, 0, 0, 0x9d, 0x01, 0x2a, 0x2c, 0x01, 0xc8, 0x00),
		"webp lossless": webp("VP8L", 0x2f, 0x2b, 0xc1, 0x31, 0x00),
		"webp extended": webp("VP8X", 0, 0, 0, 0, 0x2b, 0x01, 0x00, 0xc7, 0x00, 0x00),
	} {
		if w, h := ImageSize(data); w != 300 || h != 200 {
			t.Errorf("%s = %d x %d, want 300 x 200", name, w, h)
		}
	}
	for name, data := range map[string][]byte{"nothing": nil, "cut short": []byte("\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01"), "short webp": []byte("RIFF\x1a\x00\x00\x00WEBPVP8 \x0e\x00\x00\x00"), "text": []byte("hello")} {
		if w, h := ImageSize(data); w != 0 || h != 0 {
			t.Errorf("%s = %d x %d, want none", name, w, h)
		}
	}
}
