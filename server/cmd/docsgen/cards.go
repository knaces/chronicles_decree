package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"time"

	"chronicles-decree/server/internal/bundle"
	"chronicles-decree/server/internal/defaults"
)

// generateCardExamples writes the commented card references in
// server/defaults as plain JSON bundles the library can import.
func generateCardExamples(root string) (map[string][]byte, error) {
	out := map[string][]byte{}
	for _, kind := range []string{"character", "universe"} {
		rel := "server/defaults/" + kind + ".jsonc"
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

// packCardExample packs the example with pictures as a person would: the card
// file and the folder beside it. The name is relative to the generated folder.
func packCardExample(root string) (string, []byte, error) {
	const card = "universe-pictures"
	dir := filepath.Join(root, "server", "defaults")
	raw, err := os.ReadFile(filepath.Join(dir, card+".jsonc"))
	if err != nil {
		return "", nil, err
	}
	files := []bundle.File{{Path: card + ".jsonc", Data: raw}}
	pictures := os.DirFS(filepath.Join(dir, card))
	err = fs.WalkDir(pictures, ".", func(name string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() {
			return err
		}
		data, err := fs.ReadFile(pictures, name)
		files = append(files, bundle.File{Path: name, Data: data})
		return err
	})
	if err != nil {
		return "", nil, err
	}
	packed, err := bundle.WriteArchive(files, time.Date(2026, 12, 27, 0, 0, 0, 0, time.UTC))
	return "../../server/defaults/" + card + ".zip", packed, err
}
