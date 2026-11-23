package scroll

import "testing"

// TestReusableResponseIDRequiresMatchingPrefix pins the hash gate: a provider
// response id is only reused while the cached prefix that produced it is still
// the prefix about to be sent.
func TestReusableResponseIDRequiresMatchingPrefix(t *testing.T) {
	e := &Engine{prefixHash: "h1", previousResponseID: "r1", responsePrefixHash: "h1"}
	if got := e.reusableResponseID(); got != "r1" {
		t.Fatalf("matching prefix = %q, want r1", got)
	}
	e.prefixHash = "h2"
	if got := e.reusableResponseID(); got != "" {
		t.Fatalf("changed prefix = %q, want no reuse", got)
	}
	e.prefixHash = "h1"
	e.responsePrefixHash = ""
	if got := e.reusableResponseID(); got != "" {
		t.Fatalf("unstamped id = %q, want no reuse", got)
	}
	e.responsePrefixHash = "h1"
	e.previousResponseID = ""
	if got := e.reusableResponseID(); got != "" {
		t.Fatalf("empty id = %q", got)
	}
}
