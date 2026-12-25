package provider

import "testing"

func TestClientHostFollowsTheUser(t *testing.T) {
	t.Parallel()
	m := &Manager{}
	row := API{EndpointMode: "api", BaseURL: "http://my-computer:11434/v1"}
	if m.checkClientHost(row) == nil {
		t.Fatal("an unknown address must fail")
	}
	m.NoteClientAddress("203.0.113.9", true) // internet addresses are never used
	if m.checkClientHost(row) == nil {
		t.Fatal("a public address was kept")
	}
	for _, step := range []struct {
		ip     string
		active bool
		want   string
	}{
		{"192.168.1.20", false, "http://192.168.1.20:11434/v1"},
		{"192.168.1.30", false, "http://192.168.1.20:11434/v1"}, // another device only reading
		{"192.168.1.30", true, "http://192.168.1.30:11434/v1"},
		{"::1", true, "http://[::1]:11434/v1"},
	} {
		m.NoteClientAddress(step.ip, step.active)
		if got := m.endpointFor(row).BaseURL; got != step.want {
			t.Fatalf("after %s: %s, want %s", step.ip, got, step.want)
		}
	}
	other := API{EndpointMode: "api", BaseURL: "https://api.example.com/v1"}
	if got := m.endpointFor(other).BaseURL; got != other.BaseURL || m.checkClientHost(other) != nil {
		t.Fatalf("another API changed: %s", got)
	}
}
