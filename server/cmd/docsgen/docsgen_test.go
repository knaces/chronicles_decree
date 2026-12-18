package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"chronicles-decree/server/internal/httpapi"
)

type sampleNested struct {
	Name string `json:"name"`
}

type sampleResponse struct {
	Nested sampleNested    `json:"nested"`
	Tags   []string        `json:"tags,omitempty"`
	Fields map[string]any  `json:"fields"`
	Raw    json.RawMessage `json:"raw,omitempty"`
}

type sampleNoContent struct{}

func (sampleNoContent) NoContent() bool { return true }

func TestAPIShapeRendering(t *testing.T) {
	reg := httpapi.NewRegistry()
	httpapi.Register[httpapi.NoRequest, sampleResponse](reg, "GET", "/sample", "Sample", httpapi.AccessPublic,
		func(c *httpapi.Call, req httpapi.NoRequest) (sampleResponse, error) { return sampleResponse{}, nil })
	httpapi.Register[httpapi.Empty, httpapi.Empty](reg, "POST", "/sample", "Empty", httpapi.AccessSession,
		func(c *httpapi.Call, req httpapi.Empty) (httpapi.Empty, error) { return httpapi.Empty{}, nil })
	httpapi.Register[httpapi.NoRequest, sampleNoContent](reg, "PUT", "/sample/none", "NoContent", httpapi.AccessSession,
		func(c *httpapi.Call, req httpapi.NoRequest) (sampleNoContent, error) { return sampleNoContent{}, nil })

	md, err := renderAPIRequests(reg.Routes())
	if err != nil {
		t.Fatalf("renderAPIRequests: %v", err)
	}
	text := string(md)
	for _, want := range []string{
		"a response type implementing `NoContent() bool` responds `204 No Content` with no body.",
		"No request body (`NoRequest`).",
		"Optional empty JSON object `{}`",
		"Empty JSON object `{}`.",
		"No content (`204 No Content`); the response has no body.",
		"| `nested` | Nested | `docsgen.sampleNested` | yes | nested shape: docsgen.sampleNested |",
		"| `tags` | Tags | `[]string` | no | - |",
		"| `fields` | Fields | `map[string]any` | yes | - |",
		"| `raw` | Raw | `json.RawMessage` | no | - |",
		"### docsgen.sampleNested",
		"| `name` | Name | `string` | yes | - |",
	} {
		if !strings.Contains(text, want) {
			t.Errorf("api-requests output missing %q\n%s", want, text)
		}
	}
	if strings.Contains(text, "[]uint8") {
		t.Errorf("api-requests output renders json.RawMessage as []uint8:\n%s", text)
	}
}

func TestEntityMediaUploadRequestRendering(t *testing.T) {
	reg := httpapi.NewRegistry()
	httpapi.Register[struct{}, httpapi.Empty](reg, "POST", "/characters/{id}/media", "Upload", httpapi.AccessSession,
		func(c *httpapi.Call, req struct{}) (httpapi.Empty, error) { return httpapi.Empty{}, nil })
	httpapi.Register[struct{}, httpapi.Empty](reg, "POST", "/universes/{id}/media", "Upload", httpapi.AccessSession,
		func(c *httpapi.Call, req struct{}) (httpapi.Empty, error) { return httpapi.Empty{}, nil })
	md, err := renderAPIRequests(reg.Routes())
	if err != nil {
		t.Fatalf("renderAPIRequests: %v", err)
	}
	text := string(md)
	if strings.Count(text, "raw upload body (handler-parsed; not JSON)") != 2 ||
		strings.Count(text, "multipart/form-data") != 2 ||
		strings.Count(text, "raw image bytes body") != 2 {
		t.Fatalf("upload request body documentation missing:\n%s", text)
	}
}

func TestSillyTavernUploadRequestRendering(t *testing.T) {
	routes, err := collectRoutes()
	if err != nil {
		t.Fatalf("collectRoutes: %v", err)
	}
	md, err := renderAPIRequests(routes)
	if err != nil {
		t.Fatalf("renderAPIRequests: %v", err)
	}
	text := string(md)
	for _, path := range []string{"POST /library/sillytavern/preview", "POST /library/sillytavern/import"} {
		if !strings.Contains(text, "## "+path) {
			t.Fatalf("api-requests output missing %s", path)
		}
	}
	for _, want := range []string{
		"raw upload body (handler-parsed; not JSON)",
		"tEXt", "iTXt", "zTXt", "ccv3", "chara",
		"lorebook=embedded|user|none", "min(http.max_body_bytes, 16 MiB)",
	} {
		if !strings.Contains(text, want) {
			t.Errorf("api-requests output missing %q", want)
		}
	}
	raw, err := renderHTTPContract(routes)
	if err != nil {
		t.Fatalf("renderHTTPContract: %v", err)
	}
	var doc contractDocument
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatalf("contract JSON: %v", err)
	}
	for _, path := range []string{"/library/sillytavern/preview", "/library/sillytavern/import"} {
		rt := findContractRoute(t, doc, "POST", path)
		if rt.Request.Kind != "raw_upload" {
			t.Fatalf("%s request kind = %q, want raw_upload", path, rt.Request.Kind)
		}
		if rt.Request.Type != "NoRequest" {
			t.Fatalf("%s request type = %q", path, rt.Request.Type)
		}
	}
}

func TestValidateRoutesRejectsMissingShapes(t *testing.T) {
	route := httpapi.Route{
		Method:   "GET",
		Path:     "/sample",
		Access:   httpapi.AccessPublic,
		Summary:  "Sample",
		Response: reflect.TypeOf(httpapi.Empty{}),
	}
	if err := validateRoutes([]httpapi.Route{route}); err == nil {
		t.Fatal("expected error for missing request type")
	}
	route.Request = reflect.TypeOf(httpapi.NoRequest{})
	route.Response = nil
	if err := validateRoutes([]httpapi.Route{route}); err == nil {
		t.Fatal("expected error for missing response type")
	}
	route.Response = reflect.TypeOf(httpapi.Empty{})
	route.Access = httpapi.Access("bogus")
	if err := validateRoutes([]httpapi.Route{route}); err == nil {
		t.Fatal("expected error for unknown access")
	}
}

func TestCheckAndWriteFiles(t *testing.T) {
	dir := t.TempDir()
	names := []string{"routes.md"}
	files := map[string][]byte{"routes.md": []byte("one\n")}

	if err := checkFiles(dir, names, files); err == nil || !strings.Contains(err.Error(), "missing: docs/generated/routes.md") {
		t.Fatalf("checkFiles on missing file = %v; want missing drift error", err)
	}
	if err := writeFiles(dir, names, files); err != nil {
		t.Fatalf("writeFiles: %v", err)
	}
	if err := checkFiles(dir, names, files); err != nil {
		t.Fatalf("checkFiles after write: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "routes.md"), []byte("changed\n"), 0o644); err != nil {
		t.Fatalf("overwrite: %v", err)
	}
	if err := checkFiles(dir, names, files); err == nil || !strings.Contains(err.Error(), "differs: docs/generated/routes.md") {
		t.Fatalf("checkFiles on drift = %v; want differing file error", err)
	}
}

func TestCheckASCIIRejectsNonASCII(t *testing.T) {
	if err := checkASCII("a.md", []byte("ok\n")); err != nil {
		t.Fatalf("checkASCII ASCII: %v", err)
	}
	if err := checkASCII("a.md", []byte("line\nbad \xff\n")); err == nil {
		t.Fatal("expected error for non-ASCII byte")
	}
}
