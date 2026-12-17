package main

import (
	"bytes"
	"encoding/json"
	"reflect"
	"testing"

	"chronicles-decree/server/internal/httpapi"
)

type sampleCustom struct {
	Value string
}

func (sampleCustom) MarshalJSON() ([]byte, error) { return []byte(`{}`), nil }

func findContractRoute(t *testing.T, doc contractDocument, method, path string) contractRoute {
	t.Helper()
	for _, rt := range doc.Routes {
		if rt.Method == method && rt.Path == path {
			return rt
		}
	}
	t.Fatalf("route %s %s not found in contract", method, path)
	return contractRoute{}
}

func TestHTTPContractRouteKindsAndShapes(t *testing.T) {
	reg := httpapi.NewRegistry()
	httpapi.Register[httpapi.NoRequest, sampleResponse](reg, "GET", "/sample", "Sample", httpapi.AccessPublic,
		func(c *httpapi.Call, req httpapi.NoRequest) (sampleResponse, error) { return sampleResponse{}, nil })
	httpapi.Register[httpapi.Empty, httpapi.Empty](reg, "POST", "/sample", "Empty", httpapi.AccessSession,
		func(c *httpapi.Call, req httpapi.Empty) (httpapi.Empty, error) { return httpapi.Empty{}, nil })
	httpapi.Register[httpapi.NoRequest, sampleNoContent](reg, "PUT", "/sample/none", "NoContent", httpapi.AccessSession,
		func(c *httpapi.Call, req httpapi.NoRequest) (sampleNoContent, error) { return sampleNoContent{}, nil })
	httpapi.Register[httpapi.NoRequest, sampleCustom](reg, "POST", "/sample/custom", "Custom", httpapi.AccessAdmin,
		func(c *httpapi.Call, req httpapi.NoRequest) (sampleCustom, error) { return sampleCustom{}, nil })
	httpapi.Register[[]sampleNested, httpapi.Empty](reg, "POST", "/sample/list", "List", httpapi.AccessSession,
		func(c *httpapi.Call, req []sampleNested) (httpapi.Empty, error) { return httpapi.Empty{}, nil })
	httpapi.Register[httpapi.NoRequest, httpapi.Empty](reg, "POST", "/characters/{id}/media", "Upload", httpapi.AccessSession,
		func(c *httpapi.Call, req httpapi.NoRequest) (httpapi.Empty, error) { return httpapi.Empty{}, nil })
	httpapi.RegisterStream[httpapi.NoRequest, []byte](reg, "GET", "/sample/stream", "Stream", httpapi.AccessSession,
		func(c *httpapi.Call, req httpapi.NoRequest) error { return nil })

	data, err := renderHTTPContract(reg.Routes())
	if err != nil {
		t.Fatalf("renderHTTPContract: %v", err)
	}
	if err := checkASCII("http-contract.json", data); err != nil {
		t.Fatalf("contract not ASCII: %v", err)
	}
	if len(data) == 0 || data[len(data)-1] != '\n' {
		t.Fatal("contract must end with a trailing newline")
	}
	var doc contractDocument
	if err := json.Unmarshal(data, &doc); err != nil {
		t.Fatalf("contract is not valid JSON: %v", err)
	}
	if doc.Version != 1 || doc.GeneratedBy != "server/cmd/docsgen" {
		t.Fatalf("header = version %d generated_by %q", doc.Version, doc.GeneratedBy)
	}
	if len(doc.Routes) != 7 {
		t.Fatalf("route count = %d; want 7", len(doc.Routes))
	}

	get := findContractRoute(t, doc, "GET", "/sample")
	if get.Request.Kind != "none" || get.Request.Type != "NoRequest" || get.Request.Shape != nil {
		t.Errorf("GET /sample request = %+v", get.Request)
	}
	if get.Response.Kind != "json" || get.Response.Type != "docsgen.sampleResponse" {
		t.Errorf("GET /sample response = %+v", get.Response)
	}
	if get.Response.Shape == nil || *get.Response.Shape != "docsgen.sampleResponse" {
		t.Fatalf("GET /sample response shape = %v; want docsgen.sampleResponse", get.Response.Shape)
	}
	if get.Access != "public" || get.Stream {
		t.Errorf("GET /sample access/stream = %q/%v", get.Access, get.Stream)
	}

	post := findContractRoute(t, doc, "POST", "/sample")
	if post.Request.Kind != "empty" || post.Response.Kind != "empty" || post.Response.Shape != nil {
		t.Errorf("POST /sample = %+v / %+v", post.Request, post.Response)
	}

	none := findContractRoute(t, doc, "PUT", "/sample/none")
	if none.Response.Kind != "no_content" || none.Response.Shape != nil {
		t.Errorf("PUT /sample/none response = %+v", none.Response)
	}

	custom := findContractRoute(t, doc, "POST", "/sample/custom")
	if custom.Response.Kind != "custom" || custom.Response.Shape == nil || *custom.Response.Shape != "docsgen.sampleCustom" {
		t.Errorf("POST /sample/custom response = %+v", custom.Response)
	}
	if custom.Access != "admin" {
		t.Errorf("POST /sample/custom access = %q", custom.Access)
	}
	customShape, ok := doc.Shapes["docsgen.sampleCustom"]
	if !ok || !customShape.Custom || customShape.Empty || len(customShape.Fields) != 0 {
		t.Errorf("custom shape = %+v (present %v)", customShape, ok)
	}

	list := findContractRoute(t, doc, "POST", "/sample/list")
	if list.Request.Kind != "json" || list.Request.Shape != nil || list.Request.Type != "[]docsgen.sampleNested" {
		t.Errorf("POST /sample/list request = %+v", list.Request)
	}
	nested, ok := doc.Shapes["docsgen.sampleNested"]
	if !ok || len(nested.Fields) != 1 || nested.Fields[0].JSON != "name" || nested.Fields[0].Go != "Name" ||
		nested.Fields[0].Type != "string" || !nested.Fields[0].Required {
		t.Errorf("sampleNested shape = %+v (present %v)", nested, ok)
	}
	if nested.Fields[0].Nested == nil || len(nested.Fields[0].Nested) != 0 {
		t.Errorf("sampleNested field nested = %#v; want empty array", nested.Fields[0].Nested)
	}

	upload := findContractRoute(t, doc, "POST", "/characters/{id}/media")
	if upload.Request.Kind != "raw_upload" || upload.Request.Shape != nil {
		t.Errorf("POST /characters/{id}/media request = %+v", upload.Request)
	}

	stream := findContractRoute(t, doc, "GET", "/sample/stream")
	if !stream.Stream || stream.Response.Kind != "json" || stream.Response.Shape != nil || stream.Response.Type != "[]uint8" {
		t.Errorf("GET /sample/stream = %+v", stream)
	}

	// response shape fields sorted by JSON name with nested refs per field.
	respShape, ok := doc.Shapes["docsgen.sampleResponse"]
	if !ok {
		t.Fatal("sampleResponse shape missing from shapes catalog")
	}
	wantJSON := []string{"fields", "nested", "raw", "tags"}
	if len(respShape.Fields) != len(wantJSON) {
		t.Fatalf("sampleResponse fields = %+v", respShape.Fields)
	}
	for i, want := range wantJSON {
		if respShape.Fields[i].JSON != want {
			t.Errorf("sampleResponse field[%d] json = %q; want %q", i, respShape.Fields[i].JSON, want)
		}
	}
	wantNested := []string{"docsgen.sampleNested"}
	if !reflect.DeepEqual(respShape.Fields[1].Nested, wantNested) {
		t.Errorf("nested field nested = %v; want %v", respShape.Fields[1].Nested, wantNested)
	}
	if respShape.Custom || respShape.Empty {
		t.Errorf("sampleResponse custom/empty = %v/%v", respShape.Custom, respShape.Empty)
	}

	// deterministic output across repeated renders.
	again, err := renderHTTPContract(reg.Routes())
	if err != nil {
		t.Fatalf("renderHTTPContract repeat: %v", err)
	}
	if !bytes.Equal(data, again) {
		t.Fatal("renderHTTPContract output is not deterministic")
	}
}

func TestHTTPContractEmptyShapeFlag(t *testing.T) {
	cat := newShapeCatalog(apiPkgPath())
	sh := cat.register(reflect.TypeOf(struct{}{}))
	got := contractShapeFrom(sh)
	if sh.Custom || len(sh.Fields) != 0 {
		t.Fatalf("unexpected shape: %+v", sh)
	}
	if !got.Empty || got.Fields == nil {
		t.Errorf("empty struct shape = %+v; want empty=true and [] fields", got)
	}

	emptyDoc, err := renderHTTPContract(nil)
	if err != nil {
		t.Fatalf("renderHTTPContract empty: %v", err)
	}
	var doc contractDocument
	if err := json.Unmarshal(emptyDoc, &doc); err != nil {
		t.Fatalf("empty contract JSON: %v", err)
	}
	if doc.Routes == nil || len(doc.Routes) != 0 || doc.Shapes == nil {
		t.Errorf("empty contract routes/shapes must be empty, not null: %s", emptyDoc)
	}
}
