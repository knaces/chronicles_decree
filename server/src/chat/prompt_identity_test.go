package chat

import (
	"testing"

	"chronicles-decree/server/src/api"
)

// TestPartySpecializedWindowZeroMeansUnset pins the "0 = unset" contract for
// the connection-level party window: a missing/disabled config or a zero
// window inherits the connection's normal context, and the min window is only
// used when the connection itself reports no ceiling.
func TestPartySpecializedWindowZeroMeansUnset(t *testing.T) {
	t.Parallel()
	gen := func(ps *api.PartySpecializedConfig) *generation {
		return &generation{rc: api.ResolvedConnection{PartySpecialized: ps}}
	}
	cases := []struct {
		name     string
		gen      *generation
		fallback int
		want     int
	}{
		{"nil generation", nil, 48000, 48000},
		{"no config", gen(nil), 48000, 48000},
		{"disabled ignores both windows", gen(&api.PartySpecializedConfig{Enabled: false, MinWindow: 1000, MaxWindow: 2000}), 48000, 48000},
		{"enabled zero windows inherit", gen(&api.PartySpecializedConfig{Enabled: true}), 48000, 48000},
		{"enabled max wins", gen(&api.PartySpecializedConfig{Enabled: true, MinWindow: 1000, MaxWindow: 2000}), 48000, 2000},
		{"min only fills a missing fallback", gen(&api.PartySpecializedConfig{Enabled: true, MinWindow: 1000}), 0, 1000},
		{"min only never overrides a ceiling", gen(&api.PartySpecializedConfig{Enabled: true, MinWindow: 1000}), 48000, 48000},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := partySpecializedWindow(tc.gen, tc.fallback); got != tc.want {
				t.Fatalf("window = %d, want %d", got, tc.want)
			}
		})
	}
}
