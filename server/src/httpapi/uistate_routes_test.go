package httpapi_test

import (
	"encoding/json"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"testing"

	"chronicles-decree/server/src/httpapi"
	"chronicles-decree/server/src/uistate"
)

// uiServer mounts the app routes over a fresh temp profile.
func uiServer(t *testing.T) *httptest.Server {
	t.Helper()
	mux := http.NewServeMux()
	httpapi.Mount(mux, newTestDeps(t, writeFixtureTree(t)))
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	return srv
}

// decodeInto decodes a JSON response body into T and closes it.
func decodeInto[T any](t *testing.T, res *http.Response) T {
	t.Helper()
	defer res.Body.Close()
	var v T
	if err := json.NewDecoder(res.Body).Decode(&v); err != nil {
		t.Fatalf("decode body: %v", err)
	}
	return v
}

// requireStatus asserts the status code, surfacing the body on mismatch.
func requireStatus(t *testing.T, res *http.Response, want int) {
	t.Helper()
	if res.StatusCode == want {
		return
	}
	body, _ := io.ReadAll(res.Body)
	res.Body.Close()
	t.Fatalf("status = %d, want %d; body %s", res.StatusCode, want, body)
}

// requireCode asserts the error code and returns the body.
func requireCode(t *testing.T, res *http.Response, want string) map[string]any {
	t.Helper()
	body := decodeInto[map[string]any](t, res)
	if body["code"] != want {
		t.Fatalf("code = %v, want %q; body %v", body["code"], want, body)
	}
	return body
}

// rowURL builds a row address path, appending ?scope= when set.
func rowURL(srv *httptest.Server, ui, ns, key, scope string) string {
	u := fmt.Sprintf("%s/ui-state/%s/%s/%s", srv.URL, ui, ns, key)
	if scope != "" {
		u += "?scope=" + url.QueryEscape(scope)
	}
	return u
}

// putRow writes one value body and returns the response.
func putRow(t *testing.T, srv *httptest.Server, ui, ns, key, scope, body string) *http.Response {
	t.Helper()
	return doJSON(t, "PUT", rowURL(srv, ui, ns, key, scope), body)
}

func TestUIStateReadEmpty(t *testing.T) {
	srv := uiServer(t)
	res := doJSON(t, "POST", srv.URL+"/ui-state/read", `{"ui":"alpha","scopes":["ui"]}`)
	requireStatus(t, res, http.StatusOK)
	body := decodeInto[struct {
		UI     string         `json:"ui"`
		Limits uistate.Limits `json:"limits"`
		Rows   []uistate.Row  `json:"rows"`
	}](t, res)
	if body.UI != "alpha" {
		t.Fatalf("ui = %q, want alpha", body.UI)
	}
	if body.Rows == nil || len(body.Rows) != 0 {
		t.Fatalf("rows = %v, want empty array", body.Rows)
	}
	if body.Limits != uistate.DefaultLimits {
		t.Fatalf("limits = %+v, want %+v", body.Limits, uistate.DefaultLimits)
	}
}

func TestUIStateIndex(t *testing.T) {
	srv := uiServer(t)
	type indexBody struct {
		UI     string             `json:"ui"`
		Limits uistate.Limits     `json:"limits"`
		Rows   []uistate.IndexRow `json:"rows"`
		Usage  uistate.Usage      `json:"usage"`
	}
	res := doJSON(t, "GET", srv.URL+"/ui-state/alpha", "")
	requireStatus(t, res, http.StatusOK)
	empty := decodeInto[indexBody](t, res)
	if empty.Rows == nil || len(empty.Rows) != 0 {
		t.Fatalf("rows = %v, want empty array", empty.Rows)
	}
	if empty.Usage.Rows != 0 || empty.Usage.Bytes != 0 {
		t.Fatalf("usage = %+v, want zero", empty.Usage)
	}
	if empty.Limits != uistate.DefaultLimits {
		t.Fatalf("limits = %+v, want %+v", empty.Limits, uistate.DefaultLimits)
	}

	for _, ns := range []string{"ns_alpha", "ns_beta"} {
		requireStatus(t, putRow(t, srv, "alpha", ns, "cfg", "",
			`{"revision":0,"value":{"a":1}}`), http.StatusCreated)
	}

	res = doJSON(t, "GET", srv.URL+"/ui-state/alpha?namespace=ns_alpha", "")
	requireStatus(t, res, http.StatusOK)
	filtered := decodeInto[indexBody](t, res)
	if len(filtered.Rows) != 1 || filtered.Rows[0].Namespace != "ns_alpha" {
		t.Fatalf("filtered rows = %+v, want one ns_alpha row", filtered.Rows)
	}
}

func TestUIStateGetMissing(t *testing.T) {
	srv := uiServer(t)
	requireCode(t, doJSON(t, "GET", rowURL(srv, "alpha", "ns_alpha", "k.1", "ui"), ""),
		"ui_state_missing")
}

func TestUIStatePutCreateAndRead(t *testing.T) {
	srv := uiServer(t)
	res := putRow(t, srv, "alpha", "ns_alpha", "cfg", "", `{"revision":0,"value":{"a":1,"b":2}}`)
	requireStatus(t, res, http.StatusCreated)
	created := decodeInto[uistate.Row](t, res)
	if created.Revision != 1 || created.Bytes <= 0 {
		t.Fatalf("created = %+v, want revision 1 and bytes > 0", created)
	}

	res = doJSON(t, "GET", rowURL(srv, "alpha", "ns_alpha", "cfg", "ui"), "")
	requireStatus(t, res, http.StatusOK)
	got := decodeInto[uistate.Row](t, res)
	if got.Revision != 1 {
		t.Fatalf("read revision = %d, want 1", got.Revision)
	}

	res = doJSON(t, "POST", srv.URL+"/ui-state/read",
		`{"ui":"alpha","scopes":["ui"],"select":{"ns_alpha":["cfg"]}}`)
	requireStatus(t, res, http.StatusOK)
	batch := decodeInto[struct {
		Rows []uistate.Row `json:"rows"`
	}](t, res)
	if len(batch.Rows) != 1 || batch.Rows[0].Key != "cfg" {
		t.Fatalf("batch rows = %+v, want one cfg row", batch.Rows)
	}
}

// TestUIStateMixedCaseKeys pins the amended key grammar: row keys are DB
// composite-key components, so the catalog's camelCase `prefs` keys round-trip
// through single-row PUT/GET and the batch read while ui_id/namespace stay
// lowercase and `:` stays banned.
func TestUIStateMixedCaseKeys(t *testing.T) {
	srv := uiServer(t)
	requireStatus(t, putRow(t, srv, "alpha", "prefs", "safeMode", "",
		`{"revision":0,"value":false}`), http.StatusCreated)
	requireStatus(t, putRow(t, srv, "alpha", "prefs", "lastChatId", "",
		`{"revision":0,"value":42}`), http.StatusCreated)

	res := doJSON(t, "GET", rowURL(srv, "alpha", "prefs", "safeMode", "ui"), "")
	requireStatus(t, res, http.StatusOK)
	if got := decodeInto[uistate.Row](t, res); string(got.Value) != "false" {
		t.Fatalf("safeMode value = %s, want false", got.Value)
	}

	res = doJSON(t, "POST", srv.URL+"/ui-state/read",
		`{"ui":"alpha","scopes":["ui"],"select":{"prefs":["safeMode","lastChatId"]}}`)
	requireStatus(t, res, http.StatusOK)
	batch := decodeInto[struct {
		Rows []uistate.Row `json:"rows"`
	}](t, res)
	values := make(map[string]string, len(batch.Rows))
	for _, row := range batch.Rows {
		values[row.Key] = string(row.Value)
	}
	if len(batch.Rows) != 2 || values["safeMode"] != "false" || values["lastChatId"] != "42" {
		t.Fatalf("batch rows = %+v, want prefs/safeMode false and prefs/lastChatId 42", batch.Rows)
	}
}

func TestUIStatePutConflict(t *testing.T) {
	srv := uiServer(t)
	requireStatus(t, putRow(t, srv, "alpha", "ns_alpha", "cfg", "",
		`{"revision":0,"value":{"a":1}}`), http.StatusCreated)

	res := putRow(t, srv, "alpha", "ns_alpha", "cfg", "", `{"revision":0,"value":{"a":2}}`)
	requireStatus(t, res, http.StatusConflict)
	body := requireCode(t, res, "ui_state_conflict")
	current, ok := body["current"].(map[string]any)
	if !ok || current["revision"] != float64(1) {
		t.Fatalf("current = %v, want revision 1", body["current"])
	}
}

func TestUIStatePutUpdateAndStaleToken(t *testing.T) {
	srv := uiServer(t)
	requireStatus(t, putRow(t, srv, "alpha", "ns_alpha", "cfg", "",
		`{"revision":0,"value":{"a":1}}`), http.StatusCreated)

	res := putRow(t, srv, "alpha", "ns_alpha", "cfg", "", `{"revision":1,"value":{"a":2}}`)
	requireStatus(t, res, http.StatusOK)
	if updated := decodeInto[uistate.Row](t, res); updated.Revision != 2 {
		t.Fatalf("revision = %d, want 2", updated.Revision)
	}

	res = putRow(t, srv, "alpha", "ns_alpha", "cfg", "", `{"revision":1,"value":{"a":3}}`)
	requireStatus(t, res, http.StatusConflict)
	body := requireCode(t, res, "ui_state_conflict")
	current, ok := body["current"].(map[string]any)
	if !ok || current["revision"] != float64(2) {
		t.Fatalf("current = %v, want revision 2", body["current"])
	}
}

func TestUIStatePatch(t *testing.T) {
	srv := uiServer(t)
	requireStatus(t, putRow(t, srv, "alpha", "ns_alpha", "cfg", "",
		`{"revision":0,"value":{"a":1,"b":2}}`), http.StatusCreated)

	res := putRow(t, srv, "alpha", "ns_alpha", "cfg", "", `{"revision":1,"patch":{"a":9}}`)
	requireStatus(t, res, http.StatusOK)
	patched := decodeInto[uistate.Row](t, res)
	if patched.Revision != 2 {
		t.Fatalf("revision = %d, want 2", patched.Revision)
	}
	var value map[string]any
	if err := json.Unmarshal(patched.Value, &value); err != nil {
		t.Fatalf("unmarshal value: %v", err)
	}
	if value["a"] != float64(9) || value["b"] != float64(2) {
		t.Fatalf("value = %v, want a=9 b=2", value)
	}
}

func TestUIStatePatchMissing(t *testing.T) {
	srv := uiServer(t)
	res := putRow(t, srv, "alpha", "ns_alpha", "cfg", "", `{"revision":0,"patch":{"a":9}}`)
	requireStatus(t, res, http.StatusNotFound)
	requireCode(t, res, "ui_state_missing")
}

func TestUIStateDeleteIdempotent(t *testing.T) {
	srv := uiServer(t)
	requireStatus(t, putRow(t, srv, "alpha", "ns_alpha", "cfg", "",
		`{"revision":0,"value":{"a":1}}`), http.StatusCreated)

	requireStatus(t, doJSON(t, "DELETE", rowURL(srv, "alpha", "ns_alpha", "cfg", "ui"), ""),
		http.StatusNoContent)
	requireStatus(t, doJSON(t, "GET", rowURL(srv, "alpha", "ns_alpha", "cfg", "ui"), ""),
		http.StatusNotFound)
	requireStatus(t, doJSON(t, "DELETE", rowURL(srv, "alpha", "ns_alpha", "cfg", "ui"), ""),
		http.StatusNoContent)
}

func TestUIStateDeleteNamespace(t *testing.T) {
	srv := uiServer(t)
	for _, ns := range []string{"ns_alpha", "ns_beta"} {
		requireStatus(t, putRow(t, srv, "alpha", ns, "cfg", "",
			`{"revision":0,"value":{"a":1}}`), http.StatusCreated)
	}

	requireStatus(t, doJSON(t, "DELETE", srv.URL+"/ui-state/alpha/ns_alpha?scope=ui", ""),
		http.StatusNoContent)

	body := decodeInto[struct {
		Rows []uistate.IndexRow `json:"rows"`
	}](t, doJSON(t, "GET", srv.URL+"/ui-state/alpha", ""))
	if len(body.Rows) != 1 || body.Rows[0].Namespace != "ns_beta" {
		t.Fatalf("rows = %+v, want only ns_beta", body.Rows)
	}
}

func TestUIStateDeleteUI(t *testing.T) {
	srv := uiServer(t)
	requireStatus(t, putRow(t, srv, "alpha", "ns_alpha", "cfg", "",
		`{"revision":0,"value":{"a":1}}`), http.StatusCreated)
	requireStatus(t, putRow(t, srv, "beta", "ns_alpha", "cfg", "",
		`{"revision":0,"value":{"a":1}}`), http.StatusCreated)

	requireStatus(t, doJSON(t, "DELETE", srv.URL+"/ui-state/alpha", ""), http.StatusNoContent)

	alpha := decodeInto[struct {
		Rows []uistate.IndexRow `json:"rows"`
	}](t, doJSON(t, "GET", srv.URL+"/ui-state/alpha", ""))
	if alpha.Rows == nil || len(alpha.Rows) != 0 {
		t.Fatalf("alpha rows = %v, want empty", alpha.Rows)
	}
	beta := decodeInto[struct {
		Rows []uistate.IndexRow `json:"rows"`
	}](t, doJSON(t, "GET", srv.URL+"/ui-state/beta", ""))
	if len(beta.Rows) != 1 {
		t.Fatalf("beta rows = %+v, want one untouched row", beta.Rows)
	}
}

func TestUIStateScopeIsolation(t *testing.T) {
	srv := uiServer(t)
	requireStatus(t, putRow(t, srv, "alpha", "ns_alpha", "cfg", "ui",
		`{"revision":0,"value":{"where":"ui"}}`), http.StatusCreated)
	requireStatus(t, putRow(t, srv, "alpha", "ns_alpha", "cfg", "chat:7",
		`{"revision":0,"value":{"where":"chat"}}`), http.StatusCreated)

	// Omitted ?scope= defaults to the ui scope.
	res := doJSON(t, "GET", rowURL(srv, "alpha", "ns_alpha", "cfg", ""), "")
	requireStatus(t, res, http.StatusOK)
	if got := decodeInto[uistate.Row](t, res); got.Scope != "ui" {
		t.Fatalf("default scope = %q, want ui", got.Scope)
	}

	res = doJSON(t, "GET", rowURL(srv, "alpha", "ns_alpha", "cfg", "chat:7"), "")
	requireStatus(t, res, http.StatusOK)
	if got := decodeInto[uistate.Row](t, res); got.Scope != "chat:7" {
		t.Fatalf("chat scope = %q, want chat:7", got.Scope)
	}

	// An omitted-scope PUT updates the ui row, not the chat row.
	requireStatus(t, putRow(t, srv, "alpha", "ns_alpha", "cfg", "",
		`{"revision":1,"value":{"where":"ui2"}}`), http.StatusOK)
}

func TestUIStateTooLarge(t *testing.T) {
	srv := uiServer(t)
	cap := int(uistate.DefaultLimits.BytesPerUI)

	overValue := `{"revision":0,"value":"` + strings.Repeat("a", cap) + `"}`
	res := putRow(t, srv, "alpha", "ns_alpha", "blob", "", overValue)
	requireStatus(t, res, http.StatusRequestEntityTooLarge)
	requireCode(t, res, "ui_state_too_large")

	overBody := `{"revision":0,"value":"` + strings.Repeat("a", cap+4096+128) + `"}`
	res = putRow(t, srv, "alpha", "ns_alpha", "blob", "", overBody)
	requireStatus(t, res, http.StatusRequestEntityTooLarge)
	requireCode(t, res, "ui_state_too_large")
}

func TestUIStateValidation(t *testing.T) {
	srv := uiServer(t)
	longID := strings.Repeat("a", 33)
	cases := []struct {
		name   string
		method string
		path   string
		body   string
	}{
		{"invalid ui id", "PUT", "/ui-state/Bad/ns_alpha/cfg", `{"revision":0,"value":{}}`},
		{"long ui id", "PUT", "/ui-state/" + longID + "/ns_alpha/cfg", `{"revision":0,"value":{}}`},
		{"reserved ui id", "PUT", "/ui-state/ui-state/ns_alpha/cfg", `{"revision":0,"value":{}}`},
		{"invalid namespace", "PUT", "/ui-state/alpha/NS/cfg", `{"revision":0,"value":{}}`},
		{"invalid key", "PUT", "/ui-state/alpha/ns_alpha/k:1", `{"revision":0,"value":{}}`},
		{"invalid scope", "PUT", "/ui-state/alpha/ns_alpha/cfg?scope=chat:", `{"revision":0,"value":{}}`},
		{"negative revision", "PUT", "/ui-state/alpha/ns_alpha/cfg", `{"revision":-1,"value":{}}`},
		{"value and patch", "PUT", "/ui-state/alpha/ns_alpha/cfg", `{"revision":0,"value":{},"patch":{}}`},
		{"non-object patch", "PUT", "/ui-state/alpha/ns_alpha/cfg", `{"revision":0,"patch":[1]}`},
		{"malformed body", "PUT", "/ui-state/alpha/ns_alpha/cfg", `{`},
		{"neither value nor patch", "PUT", "/ui-state/alpha/ns_alpha/cfg", `{"revision":0}`},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			res := doJSON(t, tc.method, srv.URL+tc.path, tc.body)
			requireStatus(t, res, http.StatusBadRequest)
			requireCode(t, res, "validation")
		})
	}
}

// TestUIStateRouteSet guards the docsgen route list: the /ui-state family is
// exactly the seven registered patterns (no bulk write, no relabel, no
// cross-UI scope delete).
func TestUIStateRouteSet(t *testing.T) {
	fset := token.NewFileSet()
	file, err := parser.ParseFile(fset, "httpapi.go", nil, 0)
	if err != nil {
		t.Fatalf("parse httpapi.go: %v", err)
	}
	var got []string
	ast.Inspect(file, func(n ast.Node) bool {
		call, ok := n.(*ast.CallExpr)
		if !ok || len(call.Args) == 0 {
			return true
		}
		sel, ok := call.Fun.(*ast.SelectorExpr)
		if !ok || sel.Sel.Name != "HandleFunc" {
			return true
		}
		lit, ok := call.Args[0].(*ast.BasicLit)
		if !ok || lit.Kind != token.STRING {
			return true
		}
		pattern, err := strconv.Unquote(lit.Value)
		if err != nil {
			return true
		}
		if strings.Contains(pattern, "/ui-state") {
			got = append(got, pattern)
		}
		return true
	})
	want := []string{
		"POST /ui-state/read",
		"GET /ui-state/{ui}",
		"GET /ui-state/{ui}/{ns}/{key}",
		"PUT /ui-state/{ui}/{ns}/{key}",
		"DELETE /ui-state/{ui}/{ns}/{key}",
		"DELETE /ui-state/{ui}/{ns}",
		"DELETE /ui-state/{ui}",
	}
	slices.Sort(got)
	slices.Sort(want)
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Fatalf("routes:\n%s\nwant:\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
}
