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
