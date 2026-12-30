package provider

import (
	"context"
	"math"
	"testing"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/modelinfo"
)

// The prices are rows of NanoGPT's own list, read on 2026-12-30.
func TestATrackIsPricedByTheProvidersList(t *testing.T) {
	protocol, _ := api.DefaultRegistry().Get(api.ProtocolNanoGPT)
	models, err := protocol.ParseModels([]byte(`{"data":[
		{"id":"second","category":"audio_music","pricing":{"per_second":0.0001,"minimum":0}},
		{"id":"least","category":"audio_music","pricing":{"per_second":0.0004,"minimum":0.05}},
		{"id":"flat","category":"audio_music","pricing":{"per_second":0,"minimum":0.1}},
		{"id":"track","category":"audio_music","pricing":{"per_generation":0.024}},
		{"id":"minutes","category":"audio_music","pricing":{"per_billing_interval":0.75,"billing_interval_seconds":60,"minimum":0.75}},
		{"id":"compute","category":"audio_music","pricing":{"billing":"compute","default_prepaid_ceiling":0.044}}]}`))
	if err != nil {
		t.Fatal(err)
	}
	var reported CallReport
	m := &Manager{models: modelinfo.New(t.TempDir(), nil, nil), onCall: func(_ context.Context, r CallReport) { reported = r }}
	listed := map[string]modelinfo.Listed{}
	for _, model := range models {
		listed[model.ID] = modelinfo.Listed{Track: model.Track}
	}
	m.models.RememberListed("api", listed)
	wav := make([]byte, 44+90*1000) // 90 seconds of 1000 bytes
	copy(wav, "RIFF\x00\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00\xe8\x03\x00\x00\xe8\x03\x00\x00\x01\x00\x08\x00data\x90\x5f\x01\x00")
	for model, want := range map[string]float64{"second": 0.009, "least": 0.05, "flat": 0.1, "track": 0.024, "minutes": 1.5, "compute": -1} {
		call := &callTracker{m: m, ctx: t.Context(), callCtx: t.Context(), apiID: "api", report: CallReport{Model: model}}
		call.finishMusic(wav, "", nil)
		if got := reported.EstCostUSD; (got == nil) != (want < 0) || got != nil && math.Abs(*got-want) > 1e-9 {
			t.Errorf("%s: cost %v of %v seconds, want %v", model, got, reported.AudioSeconds, want)
		}
	}
}
