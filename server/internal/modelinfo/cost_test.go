package modelinfo

import (
	"math"
	"testing"
)

func TestEntryCostTiersAndLongCache(t *testing.T) {
	entry := Entry{Raw: map[string]any{
		"input_cost_per_token": 2.5e-6, "input_cost_per_token_above_272k_tokens": 5e-6,
		"output_cost_per_token": 1.5e-5, "output_cost_per_token_above_272k_tokens": 2.25e-5,
		"cache_creation_input_token_cost": 3e-6, "cache_creation_input_token_cost_above_1hr": 6e-6,
	}}
	derivePricing(&entry)
	for name, tc := range map[string]struct {
		in, out, read, write int
		long                 bool
		want                 float64
	}{
		"short prompt":      {in: 1000, out: 100, want: 1000*2.5e-6 + 100*1.5e-5},
		"long prompt":       {in: 300000, out: 1000, want: 300000*5e-6 + 1000*2.25e-5},
		"five minute write": {in: 50000, write: 50000, want: 50000 * 3e-6},
		"hour write":        {in: 50000, write: 50000, long: true, want: 50000 * 6e-6},
	} {
		if got, ok := entry.Cost(tc.in, tc.out, tc.read, tc.write, tc.long); !ok || math.Abs(got-tc.want) > 1e-12 {
			t.Errorf("%s = %v, want %v", name, got, tc.want)
		}
	}
	if _, ok := (Entry{}).Cost(1, 1, 0, 0, false); ok {
		t.Error("an entry without prices must have no cost")
	}
}

func TestSpeechAndImageCost(t *testing.T) {
	entry := func(raw map[string]any) Entry {
		e := Entry{Raw: raw}
		derivePricing(&e)
		return e
	}
	perChar := entry(map[string]any{"input_cost_per_character": 1.5e-5})
	perSecond := entry(map[string]any{"input_cost_per_token": 6e-7, "output_cost_per_second": 0.00025})
	perToken := entry(map[string]any{"input_cost_per_token": 5e-6, "output_cost_per_image_token": 4e-5})
	perImage := entry(map[string]any{"output_cost_per_image": 0.04})
	cost := func(v float64, ok bool) float64 {
		if !ok {
			return -1
		}
		return v
	}
	for name, tc := range map[string]struct{ got, want float64 }{
		"characters":          {cost(perChar.SpeechCost(1000, 250, 0)), 0.015},
		"seconds":             {cost(perSecond.SpeechCost(1000, 250, 60)), 0.01515},
		"unknown length":      {cost(perSecond.SpeechCost(1000, 250, 0)), -1},
		"picture tokens":      {cost(perToken.ImageCost(1, 100, 1000, 0)), 0.0405},
		"tokens not reported": {cost(perToken.ImageCost(1, 0, 0, 0)), -1},
		"pictures":            {cost(perImage.ImageCost(2, 0, 0, 0)), 0.08},
	} {
		if math.Abs(tc.got-tc.want) > 1e-9 {
			t.Errorf("%s = %v, want %v", name, tc.got, tc.want)
		}
	}
}

// Embedding models have a price for input only.
func TestCostWithoutAnOutputPrice(t *testing.T) {
	entry := Entry{Raw: map[string]any{"input_cost_per_token": 2e-6, "output_cost_per_token": 0.0}}
	derivePricing(&entry)
	if got, ok := entry.Cost(1000, 0, 0, 0, false); !ok || math.Abs(got-0.002) > 1e-12 {
		t.Errorf("cost = %v, %v", got, ok)
	}
	if _, ok := entry.Cost(1000, 1, 0, 0, false); ok {
		t.Error("written text without a price must have no cost")
	}
}
