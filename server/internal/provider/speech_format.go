package provider

import (
	"bytes"
	"encoding/binary"
	"mime"
	"net/url"
	"strconv"
	"strings"

	"chronicles-decree/server/internal/api"
)

// speechFormat is the audio format asked for when the connection names none:
// mp3, except for voices that refuse it.
func speechFormat(target upstreamTarget, model string) string {
	model = strings.ToLower(model)
	switch target.apiRow.Protocol {
	case api.ProtocolNanoGPT:
		if strings.Contains(model, "gemini") {
			return "wav"
		}
	case api.ProtocolOpenRouter:
		if strings.Contains(model, "gemini") {
			return "wav"
		}
		// HeyGen gives raw samples only, which are made into a WAV here.
		if strings.HasPrefix(model, "heygen/") {
			return "pcm"
		}
	case api.ProtocolOpenAI:
		if u, err := url.Parse(target.apiRow.BaseURL); err == nil && strings.EqualFold(u.Hostname(), "api.groq.com") {
			return "wav"
		}
	}
	return "mp3"
}

// heygenRate is the sample rate OpenRouter's speech guide gives for HeyGen,
// used when the answer does not name one.
const heygenRate = 44100

// wavFromPCM puts a WAV header before raw 16-bit little-endian samples, so a
// browser can play them. Rate and channels come from the content type when it
// names them. An answer that is already a file of its own is left as it is.
func wavFromPCM(data []byte, contentType string) []byte {
	if bytes.HasPrefix(data, []byte("RIFF")) {
		return data
	}
	rate, channels := heygenRate, 1
	if _, params, err := mime.ParseMediaType(contentType); err == nil {
		if n, err := strconv.Atoi(params["rate"]); err == nil && n > 0 {
			rate = n
		}
		if n, err := strconv.Atoi(params["channels"]); err == nil && n > 0 && n <= 8 {
			channels = n
		}
	}
	data = data[:len(data)-len(data)%(2*channels)]
	out := make([]byte, 0, 44+len(data))
	le := binary.LittleEndian
	out = append(out, "RIFF"...)
	out = le.AppendUint32(out, uint32(36+len(data)))
	out = append(out, "WAVEfmt "...)
	out = le.AppendUint32(out, 16)
	out = le.AppendUint16(out, 1) // PCM
	out = le.AppendUint16(out, uint16(channels))
	out = le.AppendUint32(out, uint32(rate))
	out = le.AppendUint32(out, uint32(rate*channels*2))
	out = le.AppendUint16(out, uint16(channels*2))
	out = le.AppendUint16(out, 16)
	out = append(out, "data"...)
	out = le.AppendUint32(out, uint32(len(data)))
	return append(out, data...)
}
