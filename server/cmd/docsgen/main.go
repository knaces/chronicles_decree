// Command docsgen generates reference documentation under <root>/docs/generated
// from live server registrations, fresh tier schemas, shipped defaults, the
// Go package graph, and test sources. Generated files are never hand-edited;
// -check fails on drift naming the differing files. Both check the rules for
// written pages (lint_docs.go).
package main

import (
	"bytes"
	"errors"
	"flag"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
)

const generatedDirRel = "docs/generated"

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(args []string) error {
	fs := flag.NewFlagSet("docsgen", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	rootFlag := fs.String("root", "", "repository root (default: derived from the server module)")
	checkFlag := fs.Bool("check", false, "compare generated output with files on disk and fail on drift")
	if err := fs.Parse(args); err != nil {
		return err
	}
	root := *rootFlag
	if root == "" {
		root = defaultRoot()
	}
	absRoot, err := filepath.Abs(root)
	if err != nil {
		return fmt.Errorf("docsgen: resolve root %q: %w", root, err)
	}
	files, err := generateAll(absRoot)
	if err != nil {
		return fmt.Errorf("docsgen: %w", err)
	}
	names := make([]string, 0, len(files))
	for name := range files {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		if path.Ext(name) == ".zip" {
			continue
		}
		if err := checkASCII(name, files[name]); err != nil {
			return err
		}
	}
	genDir := filepath.Join(absRoot, filepath.FromSlash(generatedDirRel))
	if *checkFlag {
		if err := checkFiles(genDir, names, files); err != nil {
			return err
		}
		return lintDocs(absRoot)
	}
	if err := checkStoredShape(filepath.Join(genDir, "defaults.json"), files["defaults.json"]); err != nil {
		return err
	}
	if err := writeFiles(genDir, names, files); err != nil {
		return err
	}
	// The written pages too, so what -check refuses shows before a push.
	return lintDocs(absRoot)
}

func generateAll(root string) (map[string][]byte, error) {
	if !isDir(root) {
		return nil, fmt.Errorf("root directory %q does not exist", root)
	}
	out := map[string][]byte{}
	routes, err := collectRoutes()
	if err != nil {
		return nil, err
	}
	apiMD, err := renderAPIRequests(routes)
	if err != nil {
		return nil, err
	}
	contractJSON, err := renderHTTPContract(routes)
	if err != nil {
		return nil, err
	}
	out["routes.md"] = renderRoutesTable(routes)
	out["api-requests.md"] = apiMD
	out["http-contract.json"] = contractJSON
	databaseMD, err := generateDatabase()
	if err != nil {
		return nil, err
	}
	out["database.md"] = databaseMD
	defaultsMD, err := generateDefaults(root)
	if err != nil {
		return nil, err
	}
	out["defaults.md"] = defaultsMD
	defaultsJSON, err := generateDefaultsJSON(root)
	if err != nil {
		return nil, err
	}
	out["defaults.json"] = defaultsJSON
	packagesMD, err := generatePackages(root)
	if err != nil {
		return nil, err
	}
	out["packages.md"] = packagesMD
	testsMD, err := generateTests(root)
	if err != nil {
		return nil, err
	}
	out["tests.md"] = testsMD
	cards, err := generateCardExamples(root)
	if err != nil {
		return nil, err
	}
	for name, data := range cards {
		out[name] = data
	}
	name, archive, err := packCardExample(root)
	if err != nil {
		return nil, err
	}
	out[name] = archive
	return out, nil
}

func checkFiles(dir string, names []string, files map[string][]byte) error {
	var problems []string
	for _, name := range names {
		rel := path.Join(generatedDirRel, name)
		disk, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			if errors.Is(err, os.ErrNotExist) {
				problems = append(problems, "missing: "+rel)
				continue
			}
			return fmt.Errorf("docsgen: read %s: %w", rel, err)
		}
		if !bytes.Equal(disk, files[name]) {
			problems = append(problems, "differs: "+rel)
		}
	}
	if len(problems) > 0 {
		return fmt.Errorf("docsgen check failed (regenerate with docsgen):\n  %s", strings.Join(problems, "\n  "))
	}
	return nil
}

func writeFiles(dir string, names []string, files map[string][]byte) error {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return fmt.Errorf("docsgen: create %s: %w", generatedDirRel, err)
	}
	changed := 0
	for _, name := range names {
		rel := path.Join(generatedDirRel, name)
		path := filepath.Join(dir, name)
		if existing, err := os.ReadFile(path); err == nil && bytes.Equal(existing, files[name]) {
			continue
		}
		if err := os.WriteFile(path, files[name], 0o644); err != nil {
			return fmt.Errorf("docsgen: write %s: %w", rel, err)
		}
		fmt.Println("docsgen: wrote " + rel)
		changed++
	}
	if changed == 0 {
		fmt.Println("docsgen: generated docs already up to date")
	}
	return nil
}

func checkASCII(name string, data []byte) error {
	for i, b := range data {
		if b > 0x7f {
			line := bytes.Count(data[:i], []byte{'\n'}) + 1
			return fmt.Errorf("docsgen: %s: non-ASCII byte 0x%02x on line %d", name, b, line)
		}
	}
	return nil
}

// defaultRoot derives the repository root from the docsgen source location
// (<root>/server/cmd/docsgen/main.go) and falls back to "..".
func defaultRoot() string {
	_, file, _, ok := runtime.Caller(0)
	if ok {
		serverDir := filepath.Dir(filepath.Dir(filepath.Dir(file)))
		root := filepath.Dir(serverDir)
		if isDir(filepath.Join(serverDir, "defaults")) && isDir(filepath.Join(serverDir, "internal")) {
			return root
		}
	}
	return ".."
}

func isDir(path string) bool {
	info, err := os.Stat(path)
	return err == nil && info.IsDir()
}

func sortedKeys[V any](m map[string]V) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

func joinDotted(prefix, key string) string {
	if prefix == "" {
		return key
	}
	return prefix + "." + key
}

// mdCell makes a value safe for a single markdown table cell.
func mdCell(s string) string {
	s = strings.ReplaceAll(s, "\r\n", " ")
	s = strings.ReplaceAll(s, "\r", " ")
	s = strings.ReplaceAll(s, "\n", " ")
	s = strings.ReplaceAll(s, "|", "\\|")
	return strings.TrimSpace(s)
}
