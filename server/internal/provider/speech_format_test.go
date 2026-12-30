package provider

import (
	"encoding/binary"
	"testing"

	"chronicles-decree/server/internal/api"
)

func TestSpeechFormatPerVoice(t *testing.T) {
	for _, c := range []struct{ protocol, base, model, want string }{
		{api.ProtocolNanoGPT, "", "google/gemini-3.8-flash-tts", "wav"},
		{api.ProtocolOpenRouter, "", "google/gemini-2.5-pro-tts", "wav"},
		{api.ProtocolOpenRouter, "", "heygen/heygen-voice-1-turbo:free", "pcm"},
		{api.ProtocolOpenRouter, "", "hexgrad/kokoro-82m", "mp3"},
		{api.ProtocolOpenAI, "https://api.groq.com/openai/v1", "canopylabs/orpheus-v1-english", "wav"},
		{api.ProtocolOpenAI, "https://api.openai.com/v1", "tts-1", "mp3"},
	} {
		target := upstreamTarget{apiRow: API{Protocol: c.protocol, BaseURL: c.base}}
		if got := speechFormat(target, c.model); got != c.want {
			t.Errorf("%s %s = %s, want %s", c.protocol, c.model, got, c.want)
		}
	}
}

func TestWAVFromPCM(t *testing.T) {
	out := wavFromPCM([]byte{1, 2, 3, 4, 5}, "audio/pcm;rate=24000;channels=1")
	if string(out[:4]) != "RIFF" || string(out[8:12]) != "WAVE" || len(out) != 48 || binary.LittleEndian.Uint32(out[24:]) != 24000 {
		t.Fatalf("wav = %v", out)
	}
	if rate := binary.LittleEndian.Uint32(wavFromPCM([]byte{0, 0}, "audio/pcm")[24:]); rate != heygenRate {
		t.Fatalf("default rate = %d", rate)
	}
}
