package provider

import (
	"bytes"
	"encoding/binary"
	"math"
	"testing"
)

func TestAudioSeconds(t *testing.T) {
	wav := make([]byte, 44, 44+16000)
	copy(wav, "RIFF....WAVEfmt ")
	binary.LittleEndian.PutUint32(wav[16:], 16)
	binary.LittleEndian.PutUint32(wav[28:], 8000)
	copy(wav[36:], "data")
	binary.LittleEndian.PutUint32(wav[40:], 0xFFFFFFFF) // streamed: size unknown
	wav = append(wav, make([]byte, 16000)...)

	// 100 frames of 128 kbit/s at 44.1 kHz behind a tag, then a trailing tag.
	mp3 := append([]byte("ID3\x04\x00\x00\x00\x00\x00\x05"), 0xFF, 0xFB, 0x90, 0, 0)
	for range 100 {
		frame := make([]byte, 417)
		copy(frame, []byte{0xFF, 0xFB, 0x90, 0})
		mp3 = append(mp3, frame...)
	}
	mp3 = append(mp3, "TAG and a title"...)
	// 24 kHz speech uses the second version of the format.
	low := bytes.Repeat(append([]byte{0xFF, 0xF3, 0x84, 0}, make([]byte, 188)...), 50)

	opus := append([]byte("OggS...."), make([]byte, 20)...)
	opus = append(opus, "OpusHead"...)
	page := append([]byte("OggS\x00\x04"), make([]byte, 21)...)
	binary.LittleEndian.PutUint64(page[6:], 96000)
	opus = append(opus, page...)

	for name, tc := range map[string]struct {
		data []byte
		want float64
	}{
		"wav": {wav, 2}, "mp3": {mp3, 100 * 1152.0 / 44100}, "24 kHz mp3": {low, 50 * 576.0 / 24000},
		"opus": {opus, 2}, "flac": {[]byte("fLaC\xFF\xFB\x90\x00"), 0}, "cut short": {[]byte("RIFF"), 0}, "none": {nil, 0},
	} {
		if got := audioSeconds(tc.data); math.Abs(got-tc.want) > 0.001 {
			t.Errorf("%s = %v s, want %v", name, got, tc.want)
		}
	}
}
