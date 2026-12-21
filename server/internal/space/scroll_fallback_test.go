package space

import (
	"strings"
	"testing"
)

func TestDecodeScrollFallbackRoundTripsCacheKeepaliveFields(t *testing.T) {
	values := map[string]any{
		"scroll": map[string]any{
			"connection": map[string]any{
				"budget": map[string]any{"mode": "simple"},
				"cache": map[string]any{
					"ttl_secs":     float64(86400),
					"billing_mode": "subscription",
					"keepalive":    "off",
					"override": map[string]any{
						"profile": "deepseek-disk",
						"bands": []any{
							map[string]any{"from_secs": float64(0), "until_secs": float64(3600), "action": "none"},
							map[string]any{"from_secs": float64(3600), "action": "probe"},
						},
						"capabilities": map[string]any{"probe": true, "refresh": false},
						"pricing": map[string]any{
							"input_cost_per_token":                0.000001,
							"cache_read_input_cost_per_token":     0.0000001,
							"cache_creation_input_cost_per_token": 0.000002,
						},
						"economics": map[string]any{"min_refresh_discount": 0.5, "max_calls_per_hour": float64(6)},
					},
				},
			},
		},
	}
	out, err := decodeScrollFallback(values)
	if err != nil {
		t.Fatalf("decodeScrollFallback: %v", err)
	}
	c := out.Cache
	if c.TTLSeconds != 86400 || c.BillingMode != "subscription" || c.Keepalive != "off" || c.Override == nil {
		t.Fatalf("decoded cache = %+v", c)
	}
	if c.Override.Profile != "deepseek-disk" || len(c.Override.Bands) != 2 ||
		c.Override.Bands[1].UntilSecs != nil || string(c.Override.Bands[1].Action) != "probe" {
		t.Fatalf("decoded override = %+v", c.Override)
	}
	if c.Override.Capabilities == nil || c.Override.Capabilities.Refresh == nil || *c.Override.Capabilities.Refresh {
		t.Fatalf("decoded capabilities = %+v", c.Override.Capabilities)
	}
	if c.Override.Pricing == nil || c.Override.Pricing.CacheCreationInputCostPerToken == nil ||
		*c.Override.Pricing.CacheCreationInputCostPerToken != 0.000002 {
		t.Fatalf("decoded pricing = %+v", c.Override.Pricing)
	}
	if c.Override.Economics == nil || c.Override.Economics.MaxCallsPerHour == nil ||
		*c.Override.Economics.MaxCallsPerHour != 6 {
		t.Fatalf("decoded economics = %+v", c.Override.Economics)
	}
}

func TestDecodeScrollFallbackStrictErrors(t *testing.T) {
	cases := []struct {
		name   string
		values map[string]any
		want   string
	}{
		{
			name: "unknown cache key",
			values: map[string]any{
				"scroll": map[string]any{"connection": map[string]any{
					"cache": map[string]any{"ttl_secs": float64(1), "bogus": true},
				}},
			},
			want: "bogus",
		},
		{
			name: "unknown override key",
			values: map[string]any{
				"scroll": map[string]any{"connection": map[string]any{
					"cache": map[string]any{"override": map[string]any{"bogus": 1}},
				}},
			},
			want: "bogus",
		},
		{
			name: "unknown override economics key",
			values: map[string]any{
				"scroll": map[string]any{"connection": map[string]any{
					"cache": map[string]any{"override": map[string]any{"economics": map[string]any{"bogus": 1}}},
				}},
			},
			want: "bogus",
		},
		{
			name: "wrong cache type",
			values: map[string]any{
				"scroll": map[string]any{"connection": map[string]any{
					"cache": "fast",
				}},
			},
			want: "cannot unmarshal string",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := decodeScrollFallback(tc.values)
			if err == nil {
				t.Fatal("expected strict decode error")
			}
			if !strings.Contains(err.Error(), tc.want) {
				t.Errorf("error %q missing %q", err, tc.want)
			}
		})
	}
}

func TestDecodeScrollFallbackAbsentBlocks(t *testing.T) {
	if out, err := decodeScrollFallback(nil); err != nil || out != nil {
		t.Fatalf("nil values = %+v, %v", out, err)
	}
	if out, err := decodeScrollFallback(map[string]any{"scroll": map[string]any{"connection": map[string]any{}}}); err != nil || out != nil {
		t.Fatalf("empty connection = %+v, %v", out, err)
	}
}
