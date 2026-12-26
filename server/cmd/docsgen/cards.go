package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"

	"chronicles-decree/server/internal/defaults"
)

// generateCardExamples writes the commented card references in
// server/docs/cards as plain JSON bundles the library can import.
func generateCardExamples(root string) (map[string][]byte, error) {
	out := map[string][]byte{}
	for _, kind := range []string{"character", "universe"} {
		rel := "server/docs/cards/" + kind + ".jsonc"
		raw, err := os.ReadFile(filepath.Join(root, filepath.FromSlash(rel)))
		if err != nil {
			return nil, err
		}
		value, err := defaults.ParseJSONC(raw)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", rel, err)
		}
		var buf bytes.Buffer
		enc := json.NewEncoder(&buf)
		enc.SetEscapeHTML(false)
		enc.SetIndent("", "  ")
		if err := enc.Encode(value); err != nil {
			return nil, fmt.Errorf("%s: %w", rel, err)
		}
		out["example-"+kind+".json"] = buf.Bytes()
	}
	return out, nil
}
