// Package tts is the text-to-speech placeholder (spec §7 MISC:
// "Text to Speech (Low Priority): Probably similar design as
// above").
//
// Not started. Expected shape: like image — decoupled background
// generation on tts-type connections with placeholder UI. Provider is the
// backend seam so a concrete transport lands as an adapter plus a job
// runner (PriorityTTS) instead of new scheduler branches.
package tts

import (
	"context"

	"chronicles-decree/server/src/api"
)

// Request is one synthesis request. Voice/Model/Format are provider-owned
// strings; empty values mean "provider default".
type Request struct {
	Text   string `json:"text"`
	Voice  string `json:"voice,omitempty"`
	Model  string `json:"model,omitempty"`
	Format string `json:"format,omitempty"`
}

// Result is synthesized audio.
type Result struct {
	Audio []byte `json:"-"`
	MIME  string `json:"mime,omitempty"`
}

// Provider is one TTS backend adapter, modeled on the image drivers:
// resolved endpoint + secret in, bytes out.
//
// Removal condition: implement with D-005 or delete the placeholder.
type Provider interface {
	Synthesize(ctx context.Context, rc api.ResolvedConnection, secret string, req Request) (Result, error)
}
