package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestGenerateDefaultsJSONSnapshot(t *testing.T) {
	root := filepath.Join("..", "..", "..")
	data, err := generateDefaultsJSON(root)
	if err != nil {
		t.Fatalf("generateDefaultsJSON: %v", err)
	}
	if len(data) == 0 || data[len(data)-1] != '\n' {
		t.Fatal("defaults.json must end with a trailing newline")
	}
	for i, b := range data {
		if b > 0x7f {
			t.Fatalf("defaults.json has non-ASCII byte 0x%02x at %d", b, i)
		}
	}
	var snap struct {
		Version     int    `json:"version"`
		GeneratedBy string `json:"generated_by"`
		CatalogHash string `json:"catalog_hash"`
		Catalogs    []struct {
			ID      string         `json:"id"`
			Version string         `json:"version"`
			Values  map[string]any `json:"values"`
		} `json:"catalogs"`
		ProfileSchema map[string]any   `json:"profile_schema"`
		ProfileUnits  []map[string]any `json:"profile_units"`
		Defines       []map[string]any `json:"defines"`
		Guided        struct {
			CatalogVersion string           `json:"catalog_version"`
			Kinds          []map[string]any `json:"kinds"`
			Definitions    []struct {
				Kind     string         `json:"kind"`
				Version  string         `json:"version"`
				Template string         `json:"template"`
				Schema   map[string]any `json:"schema"`
			} `json:"definitions"`
		} `json:"guided"`
		Templates struct {
			Universes  []map[string]any `json:"universes"`
			Characters []map[string]any `json:"characters"`
		} `json:"templates"`
		Promptbook struct {
			Version string           `json:"version"`
			Seeds   []map[string]any `json:"seeds"`
		} `json:"promptbook"`
	}
	if err := json.Unmarshal(data, &snap); err != nil {
		t.Fatalf("defaults.json is not valid JSON: %v", err)
	}
	if snap.Version != 1 || snap.GeneratedBy != "server/cmd/docsgen" {
		t.Fatalf("snapshot header = %d/%q", snap.Version, snap.GeneratedBy)
	}
	if len(snap.CatalogHash) != 64 {
		t.Fatalf("catalog_hash = %q, want 64 hex chars", snap.CatalogHash)
	}
	ids := make([]string, len(snap.Catalogs))
	for i, cat := range snap.Catalogs {
		ids[i] = cat.ID
	}
	if strings.Join(ids, ",") != "app,profile,scroll,cache" {
		t.Fatalf("catalog ids = %v", ids)
	}
	for _, cat := range snap.Catalogs {
		if cat.ID == "cache" && (cat.Version != "4" || cat.Values["fallback"] != "generic-memory") {
			t.Fatalf("cache catalog = %q/%#v", cat.Version, cat.Values["fallback"])
		}
	}
	if len(snap.ProfileSchema) == 0 || len(snap.ProfileUnits) == 0 {
		t.Fatal("profile schema/units missing from snapshot")
	}
	if len(snap.Defines) != 10 {
		t.Fatalf("defines = %d, want 10", len(snap.Defines))
	}
	if snap.Guided.CatalogVersion != "1" || len(snap.Guided.Kinds) != 8 || len(snap.Guided.Definitions) != 8 {
		t.Fatalf("guided = version %q kinds %d definitions %d", snap.Guided.CatalogVersion, len(snap.Guided.Kinds), len(snap.Guided.Definitions))
	}
	for _, def := range snap.Guided.Definitions {
		if def.Kind == "" || def.Version == "" || def.Template == "" || len(def.Schema) == 0 {
			t.Fatalf("guided definition incomplete: %+v", def)
		}
	}
	if snap.Promptbook.Version == "" || len(snap.Promptbook.Seeds) == 0 {
		t.Fatalf("promptbook export = %+v", snap.Promptbook)
	}
	if len(snap.Templates.Universes) == 0 || len(snap.Templates.Characters) == 0 {
		t.Fatalf("template catalog empty: universes=%d characters=%d", len(snap.Templates.Universes), len(snap.Templates.Characters))
	}
}

func TestDefaultsJSONCheckedIntoGeneratedDir(t *testing.T) {
	path := filepath.Join("..", "..", "..", "docs", "generated", "defaults.json")
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read generated defaults.json: %v", err)
	}
	fresh, err := generateDefaultsJSON(filepath.Join("..", "..", ".."))
	if err != nil {
		t.Fatalf("generateDefaultsJSON: %v", err)
	}
	if string(data) != string(fresh) {
		t.Fatal("docs/generated/defaults.json is stale; run scripts/docs.ps1")
	}
}
