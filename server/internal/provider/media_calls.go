package provider

import (
	"bytes"
	"encoding/binary"
	"time"
	"unicode/utf8"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/modelinfo"
)

// media_calls.go records calls that return a picture or sound. Providers bill
// them by picture, character or second, so those are counted beside any tokens.

// finishSpeech reports one speech call. The body is not kept: its text is the
// chat row's own.
func (t *callTracker) finishSpeech(text string, audio []byte, responseID string, err error) {
	if t == nil {
		return
	}
	t.report.Request = nil
	t.report.InputChars = utf8.RuneCountInString(text)
	t.report.AudioSeconds = audioSeconds(audio)
	t.report.ResponseID = responseID
	t.finishMedia(err, len(audio) > 0, func(entry modelinfo.Entry) (float64, bool) {
		tokens := t.m.tok.ForConnection(t.tokName, t.report.Model).Count(text)
		return entry.SpeechCost(t.report.InputChars, tokens, t.report.AudioSeconds)
	})
}

// finishEmbedding reports one embedding call. The texts are lore and chat the
// app already holds, so only their size is kept.
func (t *callTracker) finishEmbedding(chars, tokens int, err error) {
	if t == nil {
		return
	}
	t.embedding = true
	t.report.Request = nil
	t.report.InputChars = chars
	if tokens > 0 {
		t.report.Reported = &api.Usage{PromptTokens: tokens}
	}
	t.finishMedia(err, err == nil, func(entry modelinfo.Entry) (float64, bool) {
		if tokens == 0 {
			return 0, false
		}
		return entry.Cost(tokens, 0, 0, 0, false)
	})
}

// finishImages reports one image call that made images pictures, whether or not
// they could be used afterwards.
func (t *callTracker) finishImages(images int, err error) {
	if t == nil {
		return
	}
	t.report.Images = images
	t.finishMedia(err, images > 0, func(entry modelinfo.Entry) (float64, bool) {
		in, out, read := 0, 0, 0
		if u := t.report.Reported; u != nil {
			in, out, read = u.PromptTokens, u.CompletionTokens, u.CacheReadTokens
		}
		return entry.ImageCost(images, in, out, read)
	})
}

// finishMedia emits the report once. A call that made nothing is not priced.
func (t *callTracker) finishMedia(err error, made bool, price func(modelinfo.Entry) (float64, bool)) {
	r := &t.report
	r.Status = CallOK
	if err != nil {
		r.Status, r.Error = callStatus(t.callCtx), err.Error()
	}
	r.DurationMs = time.Since(t.start).Milliseconds()
	if made && isFreeModel(r.Model) {
		r.EstCostUSD = new(float64)
	} else if made && t.m.models != nil {
		entry, ok := t.m.models.LookupHint(t.protocol, r.Model)
		// The lists state token prices; pictures and speech are priced otherwise.
		if t.embedding {
			entry, ok = t.m.models.Listed(t.apiID, r.Model).Priced(entry, ok)
		}
		if ok || t.track != nil {
			if cost, ok := price(entry); ok {
				r.EstCostUSD = &cost
			}
		}
	}
	t.m.onCall(t.ctx, *r)
}

// audioSeconds reads the length of MP3, WAV and Ogg Opus audio (0 = unknown).
func audioSeconds(data []byte) float64 {
	switch {
	case len(data) > 44 && bytes.HasPrefix(data, []byte("RIFF")):
		return wavSeconds(data)
	case bytes.HasPrefix(data, []byte("OggS")):
		return opusSeconds(data)
	case bytes.HasPrefix(data, []byte("ID3")), len(data) > 1 && data[0] == 0xFF && data[1]&0xE6 == 0xE2:
		return mp3Seconds(data)
	}
	return 0
}

func wavSeconds(data []byte) float64 {
	var rate uint32
	for at := 12; at+8 <= len(data); {
		size := int(binary.LittleEndian.Uint32(data[at+4:]))
		rest := len(data) - at - 8
		switch string(data[at : at+4]) {
		case "fmt ":
			if rest >= 12 {
				rate = binary.LittleEndian.Uint32(data[at+16:]) // bytes per second
			}
		case "data":
			if rate == 0 {
				return 0
			}
			return float64(min(size, rest)) / float64(rate) // a streamed file claims too much
		}
		at += 8 + min(size, rest) + size&1
	}
	return 0
}

// opusSeconds reads the sample position of the last page; Opus counts at 48 kHz.
func opusSeconds(data []byte) float64 {
	last := bytes.LastIndex(data, []byte("OggS"))
	if !bytes.Contains(data[:min(len(data), 64)], []byte("OpusHead")) || last+14 > len(data) {
		return 0
	}
	samples := int64(binary.LittleEndian.Uint64(data[last+6:]))
	return float64(max(0, samples)) / 48000
}

var (
	mp3RatesV1 = [16]int{0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320}
	mp3RatesV2 = [16]int{0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160}
	mp3Samples = [4]int{44100, 48000, 32000, 0}
)

// mp3Seconds adds up the Layer III frames, so variable bit rates count right.
func mp3Seconds(data []byte) float64 {
	at := 0
	if len(data) >= 10 && bytes.HasPrefix(data, []byte("ID3")) {
		at = 10 + int(data[6]&0x7F)<<21 + int(data[7]&0x7F)<<14 + int(data[8]&0x7F)<<7 + int(data[9]&0x7F)
	}
	seconds := 0.0
	for at+4 <= len(data) {
		version, layer := data[at+1]>>3&3, data[at+1]>>1&3
		rate := mp3Samples[data[at+2]>>2&3]
		kbps, samples := mp3RatesV2[data[at+2]>>4], 576
		if version == 3 {
			kbps, samples = mp3RatesV1[data[at+2]>>4], 1152
		}
		if data[at] != 0xFF || data[at+1]&0xE0 != 0xE0 || version == 1 || layer != 1 || rate == 0 || kbps == 0 {
			at++ // not a frame: a tag or damage
			continue
		}
		switch version {
		case 2:
			rate /= 2
		case 0:
			rate /= 4
		}
		at += samples/8*kbps*1000/rate + int(data[at+2]>>1&1)
		seconds += float64(samples) / float64(rate)
	}
	return seconds
}
