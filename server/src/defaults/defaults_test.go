package defaults

import (
	"os"
	"path/filepath"
	"testing"
)

func TestParseAppliesFallbacks(t *testing.T) {
	t.Parallel()
	d, err := Parse([]byte(`{
		// annotated template
		"app": {"port": 9000, "listen": "0.0.0.0"},
		"user": {"party_group_response_pre": "GROUP"}
	}`))
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	if d.App.Port != 9000 || d.App.Listen != "0.0.0.0" {
		t.Fatalf("app = %+v", d.App)
	}
	if d.User.PartyGroupResponsePre != "GROUP" {
		t.Fatalf("group pre = %q", d.User.PartyGroupResponsePre)
	}
	if d.User.PartySingleResponsePre == "" {
		t.Fatal("single pre fallback missing")
	}
}

func TestParseDefaultsOnEmpty(t *testing.T) {
	t.Parallel()
	d, err := Parse([]byte(`{}`))
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	if d.App.Port != 8080 || d.App.Listen != "127.0.0.1" {
		t.Fatalf("app defaults = %+v", d.App)
	}
}

func TestShippedDefaultsParse(t *testing.T) {
	t.Parallel()
	path := filepath.Join("..", "..", "..", "templates", "defaults.json")
	if _, err := os.Stat(path); err != nil {
		t.Skipf("shipped template not present: %v", err)
	}
	d, err := Load(path)
	if err != nil {
		t.Fatalf("Load shipped defaults: %v", err)
	}
	if d.User.PartySingleResponsePre == "" || d.User.PartyGroupResponsePre == "" {
		t.Fatalf("shipped defaults missing base prompts: %+v", d.User)
	}
}
