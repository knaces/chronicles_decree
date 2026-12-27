package provider

import (
	"math"
	"testing"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/modelinfo"
)

func TestEstimateUsesTheProvidersListedPrices(t *testing.T) {
	m := &Manager{models: modelinfo.New(t.TempDir(), nil, nil)}
	m.models.RememberListed("api", map[string]modelinfo.Listed{"nobody/model": {Input: 2, Output: 4}})
	report := CallReport{Model: "nobody/model", Status: CallOK,
		Reported: &api.Usage{PromptTokens: 1000, CompletionTokens: 500}}
	got := m.estimateCost("api", api.ProtocolOpenRouter, "", report)
	if got == nil || math.Abs(*got-0.004) > 1e-12 {
		t.Fatalf("cost = %v", got)
	}
	if got := m.estimateCost("other", api.ProtocolOpenRouter, "", report); got != nil {
		t.Fatalf("another API's prices used: %v", *got)
	}
}
