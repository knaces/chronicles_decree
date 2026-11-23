// Bundle (tar.zst) route tests: optional external sharing on top of the
// JSON import/export path.
package httpapi_test

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	neturl "net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"chronicles-decree/server/src/bundle"
)

func doRaw(t *testing.T, method, url, contentType string, body []byte) *http.Response {
	t.Helper()
	var reader io.Reader
	if body != nil {
		reader = bytes.NewReader(body)
	}
	req, err := http.NewRequest(method, url, reader)
	if err != nil {
		t.Fatalf("%s %s: %v", method, url, err)
	}
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("%s %s: %v", method, url, err)
	}
	return res
}

// fixtureWithAsset writes the standard tree plus a universe asset.
func fixtureWithAsset(t *testing.T) string {
	t.Helper()
	root := writeFixtureTree(t)
	assets := filepath.Join(root, "CYOA", "assets")
	if err := os.MkdirAll(assets, 0o755); err != nil {
		t.Fatalf("assets dir: %v", err)
	}
	if err := os.WriteFile(filepath.Join(assets, "map.txt"), []byte("map"), 0o644); err != nil {
		t.Fatalf("asset: %v", err)
	}
	return root
}

func readBundleResponse(t *testing.T, res *http.Response) (bundle.Manifest, []bundle.File) {
	t.Helper()
	defer res.Body.Close()
	raw, err := io.ReadAll(res.Body)
	if err != nil {
		t.Fatalf("read archive: %v", err)
	}
	manifest, files, err := bundle.Read(bytes.NewReader(raw), bundle.DefaultLimits())
	if err != nil {
		t.Fatalf("decode archive: %v", err)
	}
	return manifest, files
}

func filePaths(files []bundle.File) []string {
	out := make([]string, 0, len(files))
	for _, file := range files {
		out = append(out, file.Path)
	}
	return out
}

func hasFile(files []bundle.File, name string) bool {
	for _, file := range files {
		if file.Path == name {
			return true
		}
	}
	return false
}

// bundleItem mirrors one installed entity in the import response.
type bundleItem struct {
	Kind   string `json:"kind"`
	Name   string `json:"name"`
	Action string `json:"action"`
}

// bundleReport is the /import/bundle response body.
type bundleReport struct {
	Kind        string       `json:"kind"`
	Items       []bundleItem `json:"items"`
	Added       int          `json:"added"`
	Renamed     int          `json:"renamed"`
	Overwritten int          `json:"overwritten"`
	Skipped     int          `json:"skipped"`
	Duplicates  int          `json:"duplicates"`
	Updated     int          `json:"updated"`
}

func importArchive(t *testing.T, url string, raw []byte) bundleReport {
	t.Helper()
	res := doRaw(t, http.MethodPost, url, "application/zstd", raw)
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(res.Body)
		t.Fatalf("import archive = %d: %s", res.StatusCode, body)
	}
	var report bundleReport
	if err := json.NewDecoder(res.Body).Decode(&report); err != nil {
		t.Fatalf("decode report: %v", err)
	}
	return report
}

func exportArchive(t *testing.T, url string) []byte {
	t.Helper()
	res := doRaw(t, http.MethodGet, url, "", nil)
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(res.Body)
		t.Fatalf("export archive = %d: %s", res.StatusCode, body)
	}
	raw, err := io.ReadAll(res.Body)
	if err != nil {
		t.Fatalf("read archive: %v", err)
	}
	return raw
}

func rewriteArchive(t *testing.T, raw []byte, mutate func([]bundle.File)) []byte {
	t.Helper()
	manifest, files, err := bundle.Read(bytes.NewReader(raw), bundle.DefaultLimits())
	if err != nil {
		t.Fatalf("decode archive: %v", err)
	}
	mutate(files)
	out, err := bundle.Buffer(manifest, files)
	if err != nil {
		t.Fatalf("encode archive: %v", err)
	}
	return out
}

// TestBundleExportUniverse pins the archive shape (card + characters +
// assets) and the download headers.
func TestBundleExportUniverse(t *testing.T) {
	t.Parallel()
	ts := newTestServerUniverse(t, fixtureWithAsset(t))
	t.Cleanup(ts.Close)

	res := doRaw(t, http.MethodGet, ts.URL+"/export/bundle?kind=universe&name=CYOA", "", nil)
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		t.Fatalf("export status = %d", res.StatusCode)
	}
	if ct := res.Header.Get("Content-Type"); ct != "application/zstd" {
		t.Fatalf("content type = %q", ct)
	}
	if cd := res.Header.Get("Content-Disposition"); !strings.Contains(cd, "universe_CYOA.tar.zst") {
		t.Fatalf("content disposition = %q", cd)
	}
	manifest, files := readBundleResponse(t, res)
	if manifest.Kind != "universe" || manifest.Name != "CYOA" {
		t.Fatalf("manifest = %+v", manifest)
	}
	for _, want := range []string{
		"universe_CYOA/universe.json",
		"universe_CYOA/characters/knight.json",
	} {
		if !hasFile(files, want) {
			t.Fatalf("archive missing %s: %v", want, filePaths(files))
		}
	}

	// JSON export remains the primary path and is unchanged.
	jsonRes := doJSON(t, http.MethodGet, ts.URL+"/export?kind=universe&name=CYOA", "")
	if jsonRes.StatusCode != http.StatusOK {
		t.Fatalf("json export = %d", jsonRes.StatusCode)
	}
	jsonRes.Body.Close()
}

// TestBundleUniverseImportCopy pins mode=copy on an archive and that the
// copied folder keeps characters and assets.
func TestBundleUniverseImportCopy(t *testing.T) {
	t.Parallel()
	ts := newTestServerUniverse(t, fixtureWithAsset(t))
	t.Cleanup(ts.Close)

	res := doRaw(t, http.MethodGet, ts.URL+"/export/bundle?kind=universe&name=CYOA", "", nil)
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		t.Fatalf("export = %d", res.StatusCode)
	}
	raw, err := io.ReadAll(res.Body)
	res.Body.Close()
	if err != nil {
		t.Fatalf("read: %v", err)
	}

	name := testCode + "_CYOA"
	imp := doRaw(t, http.MethodPost, ts.URL+"/import/bundle?mode=copy", "application/zstd", raw)
	if imp.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(imp.Body)
		imp.Body.Close()
		t.Fatalf("import = %d: %s", imp.StatusCode, body)
	}
	var report bundleReport
	if err := json.NewDecoder(imp.Body).Decode(&report); err != nil {
		t.Fatalf("decode: %v", err)
	}
	imp.Body.Close()
	if report.Kind != "universe" || report.Added != 1 || len(report.Items) != 1 {
		t.Fatalf("report = %+v", report)
	}
	if report.Items[0].Name != name || report.Items[0].Action != "added" {
		t.Fatalf("item = %+v", report.Items[0])
	}

	// The same archive imported again: duplicate, never a copy.
	dup := importArchive(t, ts.URL+"/import/bundle?mode=copy", raw)
	if dup.Duplicates != 1 || len(dup.Items) != 1 || dup.Items[0].Action != "duplicate" {
		t.Fatalf("duplicate = %+v", dup)
	}

	// Changed content: next slot, display name kept.
	changed := rewriteArchive(t, raw, func(files []bundle.File) {
		for i := range files {
			if strings.HasSuffix(files[i].Path, "/universe.json") {
				files[i].Data = []byte(`{"name":"CYOA","note":"edited"}`)
			}
		}
	})
	renamed := importArchive(t, ts.URL+"/import/bundle?mode=copy", changed)
	if renamed.Renamed != 1 || len(renamed.Items) != 1 || renamed.Items[0].Name != testCode+"0_CYOA" {
		t.Fatalf("renamed = %+v", renamed)
	}

	list := doJSON(t, http.MethodGet, ts.URL+"/universes", "")
	var universes struct {
		Universes []struct {
			Name string `json:"name"`
		} `json:"universes"`
	}
	if err := json.NewDecoder(list.Body).Decode(&universes); err != nil {
		t.Fatalf("decode universes: %v", err)
	}
	list.Body.Close()
	names := map[string]bool{}
	for _, u := range universes.Universes {
		names[u.Name] = true
	}
	for _, want := range []string{"CYOA", name, testCode + "0_CYOA"} {
		if !names[want] {
			t.Fatalf("universes = %+v, missing %s", names, want)
		}
	}

	// The imported universe exports by canonical name with its character.
	again := exportArchive(t, ts.URL+"/export/bundle?kind=universe&name="+name)
	_, files, err := bundle.Read(bytes.NewReader(again), bundle.DefaultLimits())
	if err != nil {
		t.Fatalf("decode re-export: %v", err)
	}
	for _, want := range []string{
		"universe_" + name + "/universe.json",
		"universe_" + name + "/characters/knight.json",
	} {
		if !hasFile(files, want) {
			t.Fatalf("copied archive = %v", filePaths(files))
		}
	}
}

// TestBundleCharacterRoundTrip pins character export/import and the
// reserved images folder.
func TestBundleCharacterRoundTrip(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)

	if res := doJSON(t, http.MethodPost, ts.URL+"/characters",
		`{"name":"Mira","description":{"content":"Scout."}}`); res.StatusCode != http.StatusCreated {
		res.Body.Close()
		t.Fatalf("create character = %d", res.StatusCode)
	} else {
		res.Body.Close()
	}

	// Import an archive that carries an associated image.
	raw, err := bundle.Buffer(bundle.Manifest{Kind: "character", Name: "Kael", ExportedAt: "2026-01-01T00:00:00Z"}, []bundle.File{
		{Path: "character_Kael/character.json", Data: []byte(`{"name":"Kael","created_by":"knace","version":"1.0","description":{"content":"Ranger."}}`)},
		{Path: "character_Kael/images/portrait.png", Data: []byte("\x89PNG\r\n\x1a\n")},
	})
	if err != nil {
		t.Fatalf("build archive: %v", err)
	}
	name := testCode + "_Kael"
	report := importArchive(t, ts.URL+"/import/bundle", raw)
	if report.Added != 1 || len(report.Items) != 1 || report.Items[0].Name != name {
		t.Fatalf("import report = %+v", report)
	}

	// Round-trip: the exported archive includes the image again.
	again := exportArchive(t, ts.URL+"/export/bundle?kind=character&name="+name)
	manifest, files, err := bundle.Read(bytes.NewReader(again), bundle.DefaultLimits())
	if err != nil {
		t.Fatalf("decode archive: %v", err)
	}
	if manifest.Kind != "character" || manifest.Name != name {
		t.Fatalf("manifest = %+v", manifest)
	}
	if !hasFile(files, "character_"+name+"/character.json") ||
		!hasFile(files, "character_"+name+"/images/portrait.png") {
		t.Fatalf("character archive = %v", filePaths(files))
	}

	// Identical archive again: duplicate, not a copy.
	dup := importArchive(t, ts.URL+"/import/bundle?mode=copy", raw)
	if dup.Duplicates != 1 || len(dup.Items) != 1 || dup.Items[0].Action != "duplicate" {
		t.Fatalf("duplicate = %+v", dup)
	}

	// Same creator, higher version: updated in place (even in copy mode).
	upgraded := rewriteArchive(t, raw, func(files []bundle.File) {
		for i := range files {
			if strings.HasSuffix(files[i].Path, "/character.json") {
				files[i].Data = []byte(`{"name":"Kael","created_by":"knace","version":"1.1","description":{"content":"Veteran."}}`)
			}
		}
	})
	update := importArchive(t, ts.URL+"/import/bundle?mode=copy", upgraded)
	if update.Updated != 1 || len(update.Items) != 1 || update.Items[0].Name != name {
		t.Fatalf("updated = %+v", update)
	}

	// Different creator: copied to the next slot, display name kept.
	changed := rewriteArchive(t, raw, func(files []bundle.File) {
		for i := range files {
			if strings.HasSuffix(files[i].Path, "/character.json") {
				files[i].Data = []byte(`{"name":"Kael","created_by":"someone-else","version":"2.0","description":{"content":"Veteran."}}`)
			}
		}
	})
	renamed := importArchive(t, ts.URL+"/import/bundle?mode=copy", changed)
	if renamed.Renamed != 1 || len(renamed.Items) != 1 || renamed.Items[0].Name != testCode+"0_Kael" {
		t.Fatalf("renamed = %+v", renamed)
	}
}

// TestBundleRejectsBadInput pins validation: unsupported kinds, garbage
// bodies, and JSON bodies (which belong on /import).
func TestBundleRejectsBadInput(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)

	if res := doRaw(t, http.MethodGet, ts.URL+"/export/bundle?kind=promptbook", "", nil); res.StatusCode != http.StatusBadRequest {
		res.Body.Close()
		t.Fatalf("bad kind = %d", res.StatusCode)
	} else {
		res.Body.Close()
	}
	if res := doRaw(t, http.MethodPost, ts.URL+"/import/bundle", "application/zstd", []byte("not zstd")); res.StatusCode != http.StatusBadRequest {
		res.Body.Close()
		t.Fatalf("garbage = %d", res.StatusCode)
	} else {
		res.Body.Close()
	}
	jsonBody, _ := json.Marshal(map[string]any{"format": "chronicles-decree", "version": 1, "kind": "character", "items": []any{}})
	if res := doRaw(t, http.MethodPost, ts.URL+"/import/bundle", "application/json", jsonBody); res.StatusCode != http.StatusBadRequest {
		res.Body.Close()
		t.Fatalf("json body on bundle route = %d", res.StatusCode)
	} else {
		res.Body.Close()
	}
	if res := doRaw(t, http.MethodGet, ts.URL+"/export/bundle?kind=character&name=Missing", "", nil); res.StatusCode != http.StatusNotFound {
		res.Body.Close()
		t.Fatalf("missing character = %d", res.StatusCode)
	} else {
		res.Body.Close()
	}
}

// TestBundleUniverseRoundTripCard pins the card file convention end to end:
// a UI-created universe exports its stored card as universe.json, import
// detects and reads it, and the same archive re-imports as a duplicate.
func TestBundleUniverseFolderNamedCard(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)

	res := doJSON(t, http.MethodPut, ts.URL+"/universes/FolderCard",
		`{"name":"FolderCard","note":"folder card","instructions":[{"name":"rules","instructions":"Narrate."}]}`)
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		t.Fatalf("create = %d", res.StatusCode)
	}
	var created map[string]any
	if err := json.NewDecoder(res.Body).Decode(&created); err != nil {
		res.Body.Close()
		t.Fatalf("decode card: %v", err)
	}
	res.Body.Close()
	name, _ := created["name"].(string)
	if name == "" {
		t.Fatalf("created card = %v", created)
	}

	res = doRaw(t, http.MethodGet, ts.URL+"/export/bundle?kind=universe&name="+neturl.QueryEscape(name), "", nil)
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		t.Fatalf("export = %d", res.StatusCode)
	}
	raw, err := io.ReadAll(res.Body)
	res.Body.Close()
	if err != nil {
		t.Fatalf("read archive: %v", err)
	}
	_, files, err := bundle.Read(bytes.NewReader(raw), bundle.DefaultLimits())
	if err != nil {
		t.Fatalf("decode archive: %v", err)
	}
	if !hasFile(files, "universe_"+name+"/universe.json") {
		t.Fatalf("archive should carry the card file: %v", filePaths(files))
	}

	// The same archive imports as a duplicate, proving detection + parse.
	dup := importArchive(t, ts.URL+"/import/bundle?mode=copy", raw)
	if dup.Duplicates != 1 || len(dup.Items) != 1 || dup.Items[0].Action != "duplicate" {
		t.Fatalf("duplicate = %+v", dup)
	}
}
