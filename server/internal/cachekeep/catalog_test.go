package cachekeep

import (
	"strings"
	"testing"
)

func TestParseCatalogValid(t *testing.T) {
	t.Parallel()
	raw := []byte(`{
	  "profiles": [
	    {
	      "id": "profile-a",
	      "match": {"host_patterns": ["*.vendor.example"], "model_patterns": ["a-*"]},
	      "mechanism": "disk-prefix",
	      "bands": [
	        {"from_secs": 0, "until_secs": 60, "action": "none"},
	        {"from_secs": 60, "until_secs": 300, "action": "probe"},
	        {"from_secs": 300, "action": "compact"}
	      ],
	      "capabilities": {"probe": true, "refresh": false, "probe_max_tokens": 1024, "usage_hit_signal": true},
	      "block_tokens": 64,
	      "economics": {"max_probe_cost_ratio": 0.5, "min_interval_secs": 30},
	      "catalog_providers": ["vendora"]
	    }
	  ],
	  "fallback": "profile-a"
	}`)
	c, err := ParseCatalog(raw)
	if err != nil {
		t.Fatalf("ParseCatalog: %v", err)
	}
	if len(c.Profiles) != 1 || c.Fallback != "profile-a" {
		t.Fatalf("catalog = %+v", c)
	}
	p := c.Profiles[0]
	if p.Mechanism != MechanismDiskPrefix || p.BlockTokens != 64 || len(p.CatalogProviders) != 1 {
		t.Fatalf("profile = %+v", p)
	}
	if !p.Capabilities.ProbeEnabled() || p.Capabilities.RefreshEnabled() {
		t.Fatalf("capabilities = %+v", p.Capabilities)
	}
	if got := p.Capabilities.ProbeMaxTokensOrDefault(2000); got != 1024 {
		t.Fatalf("probe_max_tokens = %d", got)
	}
}

func TestParseCatalogStrictErrors(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name    string
		raw     string
		wantSub string
	}{
		{"unknown top-level key", `{"profiles":[],"fallback":"x","extra":1}`, "unknown field"},
		{"unknown profile key", `{"profiles":[{"id":"a","mechanism":"none","bogus":1}],"fallback":"a"}`, "unknown field"},
		{"unknown matcher key", `{"profiles":[{"id":"a","mechanism":"none","match":{"nope":[]}}],"fallback":"a"}`, "unknown field"},
		{"unknown capabilities key", `{"profiles":[{"id":"a","mechanism":"none","capabilities":{"nope":true}}],"fallback":"a"}`, "unknown field"},
		{"unknown economics key", `{"profiles":[{"id":"a","mechanism":"none","economics":{"nope":1}}],"fallback":"a"}`, "unknown field"},
		{"unknown band key", `{"profiles":[{"id":"a","mechanism":"none","bands":[{"from_secs":0,"action":"none","x":1}]}],"fallback":"a"}`, "unknown field"},
		{"wrong type", `{"profiles":[{"id":"a","mechanism":"none"}],"fallback":7}`, "fallback"},
		{"array document", `[{"id":"a","mechanism":"none"}]`, "must be a JSON object"},
		{"empty document", `  `, "empty"},
		{"unknown mechanism", `{"profiles":[{"id":"a","mechanism":"bogus"}],"fallback":"a"}`, "unknown mechanism"},
		{"unknown action", `{"profiles":[{"id":"a","mechanism":"none","bands":[{"from_secs":0,"action":"warm"}]}],"fallback":"a"}`, "unknown action"},
		{"negative from", `{"profiles":[{"id":"a","mechanism":"none","bands":[{"from_secs":-1,"action":"none"}]}],"fallback":"a"}`, "negative"},
		{"until before from", `{"profiles":[{"id":"a","mechanism":"none","bands":[{"from_secs":10,"until_secs":10,"action":"none"}]}],"fallback":"a"}`, "until_secs"},
		{"reversed bands", `{"profiles":[{"id":"a","mechanism":"none","bands":[{"from_secs":0,"until_secs":10,"action":"none"},{"from_secs":5,"action":"probe"}]}],"fallback":"a"}`, "overlaps"},
		{"overlapping bands", `{"profiles":[{"id":"a","mechanism":"none","bands":[{"from_secs":0,"until_secs":100,"action":"none"},{"from_secs":99,"action":"probe"}]}],"fallback":"a"}`, "overlaps"},
		{"band after open-ended", `{"profiles":[{"id":"a","mechanism":"none","bands":[{"from_secs":0,"action":"none"},{"from_secs":10,"action":"probe"}]}],"fallback":"a"}`, "open-ended"},
		{"duplicate ids", `{"profiles":[{"id":"a","mechanism":"none"},{"id":"a","mechanism":"none"}],"fallback":"a"}`, "duplicate id"},
		{"missing id", `{"profiles":[{"mechanism":"none"}],"fallback":"x"}`, "id is required"},
		{"unknown fallback", `{"profiles":[{"id":"a","mechanism":"none"}],"fallback":"missing"}`, "does not reference"},
		{"missing fallback", `{"profiles":[{"id":"a","mechanism":"none"}]}`, "fallback"},
		{"negative economics ratio", `{"profiles":[{"id":"a","mechanism":"none","economics":{"max_warm_cost_ratio":-0.5}}],"fallback":"a"}`, "must not be negative"},
		{"negative economics secs", `{"profiles":[{"id":"a","mechanism":"none","economics":{"miss_cooldown_secs":-5}}],"fallback":"a"}`, "must not be negative"},
		{"empty matcher pattern", `{"profiles":[{"id":"a","mechanism":"none","match":{"host_patterns":[""]}}],"fallback":"a"}`, "must not be empty"},
		{"empty catalog provider", `{"profiles":[{"id":"a","mechanism":"none","catalog_providers":[""]}],"fallback":"a"}`, "is empty"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			_, err := ParseCatalog([]byte(tc.raw))
			if err == nil {
				t.Fatalf("expected error")
			}
			if !strings.Contains(err.Error(), tc.wantSub) {
				t.Fatalf("error %q missing %q", err.Error(), tc.wantSub)
			}
		})
	}
}

func TestWithDefaultsNoMutation(t *testing.T) {
	t.Parallel()
	c := Catalog{
		Profiles: []Profile{{
			ID: "a", Mechanism: MechanismNone,
			Capabilities: Capabilities{Probe: ptrBool(true)},
			Bands:        []Band{{FromSecs: 0, Action: ActionNone}},
		}},
		Fallback: "a",
	}
	defaults := c.WithDefaults()
	if got := defaults.Profiles[0].Capabilities.ProbeMaxTokensOrDefault(999); got != DefaultProbeMaxTokens {
		t.Fatalf("defaulted probe_max_tokens = %d", got)
	}
	if c.Profiles[0].Capabilities.ProbeMaxTokens != nil {
		t.Fatal("source catalog mutated")
	}
	if len(c.Profiles[0].Bands) != 1 || c.Profiles[0].Bands[0].UntilSecs != nil {
		t.Fatal("source bands mutated")
	}
	if _, ok := c.Profile("missing"); ok {
		t.Fatal("Profile lookup should miss")
	}
	if p, ok := c.Profile("a"); !ok || p.ID != "a" {
		t.Fatal("Profile lookup failed")
	}
}

func TestMatchGlob(t *testing.T) {
	t.Parallel()
	cases := []struct {
		pattern, value string
		want           bool
	}{
		{"*", "anything/with/slashes", true},
		{"*.dsvendor.com", "api.dsvendor.com", true},
		{"*.dsvendor.com", "dsvendor.com", false},
		{"*mimo*", "xx-mimo-yy", true},
		{"ds-*", "ds-chat", true},
		{"ds-*", "other/x", false},
		{"ds-?", "ds-x", true},
		{"ds-?", "ds-xy", false},
		{"exact", "exact", true},
		{"exact", "other", false},
		{"CASE", "case", true},
	}
	for _, tc := range cases {
		if got := matchGlob(tc.pattern, tc.value); got != tc.want {
			t.Fatalf("matchGlob(%q, %q) = %v, want %v", tc.pattern, tc.value, got, tc.want)
		}
	}
}

func TestMatcherGroups(t *testing.T) {
	t.Parallel()
	d := Descriptor{Protocol: "generic", Endpoint: "host.example/path", Model: "m1", RoutingProviders: []string{"r1"}}
	if !(&Matcher{}).matches(d) {
		t.Fatal("empty matcher should accept everything")
	}
	if !(&Matcher{Protocols: []string{"generic"}}).matches(d) {
		t.Fatal("protocol group should match")
	}
	if (&Matcher{Protocols: []string{"other"}}).matches(d) {
		t.Fatal("protocol group should reject")
	}
	if !(&Matcher{HostPatterns: []string{"nomatch", "host.example*"}}).matches(d) {
		t.Fatal("OR inside a group should match")
	}
	if !(&Matcher{RoutingProviders: []string{"r*"}}).matches(d) {
		t.Fatal("routing provider should match")
	}
	if (&Matcher{RoutingProviders: []string{"r*"}}).matches(Descriptor{}) {
		t.Fatal("routing providers should reject a descriptor with none")
	}
}
