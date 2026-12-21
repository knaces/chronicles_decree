package cachekeep

import (
	"os"
	"strings"
	"testing"
)

// TestNoProviderNamesInGoSources enforces the ownership invariant: reference
// profiles and their provider/model tokens live in data (the shipped catalog
// and overrides), never in package logic. Non-test Go sources are scanned
// for known provider tokens.
func TestNoProviderNamesInGoSources(t *testing.T) {
	t.Parallel()
	entries, err := os.ReadDir(".")
	if err != nil {
		t.Fatalf("read package dir: %v", err)
	}
	tokens := []string{
		"deepseek", "mimo", "anthropic", "openai", "openrouter",
		"nanogpt", "koboldcpp", "dsvendor", "mimovendor",
	}
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() || !strings.HasSuffix(name, ".go") || strings.HasSuffix(name, "_test.go") {
			continue
		}
		raw, err := os.ReadFile(name)
		if err != nil {
			t.Fatalf("read %s: %v", name, err)
		}
		lower := strings.ToLower(string(raw))
		for _, token := range tokens {
			if strings.Contains(lower, token) {
				t.Errorf("%s contains provider token %q", name, token)
			}
		}
	}
}
