// HTTP conditional-write tests (A-12): every editor read carries its compare
// token and every listed writer rejects a stale token with the one 409 shape.
package httpapi_test

import (
	"net/http"
	"strconv"
	"testing"
)

// tokenString normalizes an opaque token read from a JSON body (string tokens
// stay strings; integer revisions are stringified).
func tokenString(v any) string {
	switch value := v.(type) {
	case string:
		return value
	case float64:
		return strconv.FormatInt(int64(value), 10)
	default:
		return ""
	}
}

// readToken fetches one URL and returns the named token field. It pins that
// every read path now carries the token.
func readToken(t *testing.T, url, field string) string {
	t.Helper()
	res := doJSON(t, http.MethodGet, url, "")
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("GET %s = %d, want 200", url, res.StatusCode)
	}
	token := tokenString(decodeBody(t, res)[field])
	if token == "" {
		t.Fatalf("GET %s: missing %s", url, field)
	}
	return token
}

// assertConflict pins the exact 409 body shape and returns `current`.
func assertConflict(t *testing.T, res *http.Response, entity, tokenField, wantToken string) map[string]any {
	t.Helper()
	defer res.Body.Close()
	if res.StatusCode != http.StatusConflict {
		t.Fatalf("stale write = %d, want 409", res.StatusCode)
	}
	body := decodeBody(t, res)
	if len(body) != 3 {
		t.Fatalf("409 body keys = %v, want error/code/current only", body)
	}
	if body["code"] != "conflict" {
		t.Fatalf("409 code = %v, want conflict", body["code"])
	}
	if want := entity + " updated elsewhere"; body["error"] != want {
		t.Fatalf("409 error = %v, want %q", body["error"], want)
	}
	current, ok := body["current"].(map[string]any)
	if !ok {
		t.Fatalf("409 current = %v, want the detail row", body["current"])
	}
	if got := tokenString(current[tokenField]); got != wantToken {
		t.Fatalf("409 current.%s = %q, want the fresh token %q", tokenField, got, wantToken)
	}
	return current
}

// TestEditorTokenReads pins the token on every editable read.
func TestEditorTokenReads(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)

	if r := doJSON(t, http.MethodPut, ts.URL+"/user", `{"name":"Knace"}`); r.StatusCode != http.StatusOK {
		r.Body.Close()
		t.Fatalf("put user = %d", r.StatusCode)
	} else {
		r.Body.Close()
	}
	readToken(t, ts.URL+"/user", "updated_at")

	res := doJSON(t, http.MethodPost, ts.URL+"/apis",
		`{"connection":"https://api.openai.com/v1","protocol":"openai"}`)
	apiBody := decodeBody(t, res)
	res.Body.Close()
	apiID := strconv.FormatInt(int64(apiBody["id"].(float64)), 10)
	readToken(t, ts.URL+"/apis/"+apiID, "updated_at")

	res = doJSON(t, http.MethodPost, ts.URL+"/connections",
		`{"name":"gpt-4o","api_id":`+apiID+`,"config":{"model":"gpt-4o"}}`)
	connBody := decodeBody(t, res)
	res.Body.Close()
	connID := strconv.FormatInt(int64(connBody["id"].(float64)), 10)
	readToken(t, ts.URL+"/connections/"+connID, "updated_at")

	if r := doJSON(t, http.MethodPut, ts.URL+"/quickreplies/Hello", `{"text":"Hi"}`); r.StatusCode != http.StatusOK {
		r.Body.Close()
		t.Fatalf("put quick reply = %d", r.StatusCode)
	} else {
		r.Body.Close()
	}
	readToken(t, ts.URL+"/quickreplies/Hello", "updated_at_token")

	res = doJSON(t, http.MethodPost, ts.URL+"/lorebook?scope=user&lorebook=Notes",
		`{"entries":{"gate":{"description":"The gate is sealed."}}}`)
	bookBody := decodeBody(t, res)
	res.Body.Close()
	book := bookBody["id"].(string)
	readToken(t, ts.URL+"/lorebook?scope=user&lorebook="+book, "updated_at_token")
	readToken(t, ts.URL+"/lorebook/entry?scope=user&lorebook="+book+"&entry=gate", "updated_at_token")

	res = doJSON(t, http.MethodPut, ts.URL+"/universes/TokenWorld",
		`{"name":"TokenWorld","instructions":[{"name":"rules","instructions":"Be kind."}]}`)
	universeBody := decodeBody(t, res)
	res.Body.Close()
	universeName := universeBody["name"].(string)
	readToken(t, ts.URL+"/universes/"+universeName, "updated_at")

	res = doJSON(t, http.MethodPost, ts.URL+"/characters",
		`{"name":"Mira","description":{"content":"A scout."}}`)
	charBody := decodeBody(t, res)
	res.Body.Close()
	charID := strconv.FormatInt(int64(charBody["id"].(float64)), 10)
	readToken(t, ts.URL+"/characters/"+charID, "updated_at")

	res = doJSON(t, http.MethodPut, ts.URL+"/promptbook/style", `{"text":"Write tersely."}`)
	promptBody := decodeBody(t, res)
	res.Body.Close()
	promptName := promptBody["name"].(string)
	readToken(t, ts.URL+"/promptbook/"+promptName, "updated_at")
}

// TestConditionalWriteConflicts walks each conditional writer: the read token
// writes once and advances, and reusing it 409s with the fresh row in
// `current`.
func TestConditionalWriteConflicts(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)

	// user: PATCH and PUT both accept the token.
	if r := doJSON(t, http.MethodPut, ts.URL+"/user", `{"name":"Knace"}`); r.StatusCode != http.StatusOK {
		r.Body.Close()
		t.Fatalf("seed user = %d", r.StatusCode)
	} else {
		r.Body.Close()
	}
	userToken := readToken(t, ts.URL+"/user", "updated_at")
	res := doJSON(t, http.MethodPatch, ts.URL+"/user",
		`{"config":{"ui":{"radius":6}},"expected_updated_at":"`+userToken+`"}`)
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		t.Fatalf("patch user with token = %d", res.StatusCode)
	}
	first := decodeBody(t, res)
	res.Body.Close()
	patchedUser := tokenString(first["updated_at"])
	if patchedUser == userToken {
		t.Fatalf("user token did not advance: %q", userToken)
	}
	assertConflict(t, doJSON(t, http.MethodPatch, ts.URL+"/user",
		`{"config":{"ui":{"radius":7}},"expected_updated_at":"`+userToken+`"}`),
		"user", "updated_at", patchedUser)
	assertConflict(t, doJSON(t, http.MethodPut, ts.URL+"/user",
		`{"name":"Knace","expected_updated_at":"`+userToken+`"}`),
		"user", "updated_at", patchedUser)

	// api
	res = doJSON(t, http.MethodPost, ts.URL+"/apis",
		`{"connection":"https://api.openai.com/v1","protocol":"openai"}`)
	apiBody := decodeBody(t, res)
	res.Body.Close()
	apiURL := ts.URL + "/apis/" + strconv.FormatInt(int64(apiBody["id"].(float64)), 10)
	apiToken := readToken(t, apiURL, "updated_at")
	res = doJSON(t, http.MethodPatch, apiURL, `{"name":"acct","expected_updated_at":"`+apiToken+`"}`)
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		t.Fatalf("patch api with token = %d", res.StatusCode)
	}
	first = decodeBody(t, res)
	res.Body.Close()
	currentAPI := tokenString(first["updated_at"])
	if currentAPI == apiToken {
		t.Fatalf("api token did not advance: %q", apiToken)
	}
	assertConflict(t, doJSON(t, http.MethodPatch, apiURL,
		`{"name":"stale","expected_updated_at":"`+apiToken+`"}`),
		"api", "updated_at", currentAPI)

	// connection
	res = doJSON(t, http.MethodPost, ts.URL+"/connections",
		`{"name":"gpt-4o","api_id":`+strconv.FormatInt(int64(apiBody["id"].(float64)), 10)+`,"config":{"model":"gpt-4o"}}`)
	connBody := decodeBody(t, res)
	res.Body.Close()
	connURL := ts.URL + "/connections/" + strconv.FormatInt(int64(connBody["id"].(float64)), 10)
	connToken := readToken(t, connURL, "updated_at")
	res = doJSON(t, http.MethodPatch, connURL, `{"name":"gpt-4o-mini","expected_updated_at":"`+connToken+`"}`)
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		t.Fatalf("patch connection with token = %d", res.StatusCode)
	}
	first = decodeBody(t, res)
	res.Body.Close()
	currentConn := tokenString(first["updated_at"])
	if currentConn == connToken {
		t.Fatalf("connection token did not advance: %q", connToken)
	}
	assertConflict(t, doJSON(t, http.MethodPatch, connURL,
		`{"name":"stale","expected_updated_at":"`+connToken+`"}`),
		"connection", "updated_at", currentConn)

	// quick reply
	if r := doJSON(t, http.MethodPut, ts.URL+"/quickreplies/Hello", `{"text":"Hi"}`); r.StatusCode != http.StatusOK {
		r.Body.Close()
		t.Fatalf("seed quick reply = %d", r.StatusCode)
	} else {
		r.Body.Close()
	}
	replyToken := readToken(t, ts.URL+"/quickreplies/Hello", "updated_at_token")
	res = doJSON(t, http.MethodPut, ts.URL+"/quickreplies/Hello",
		`{"text":"Hi again","expected_updated_at":"`+replyToken+`"}`)
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		t.Fatalf("put quick reply with token = %d", res.StatusCode)
	}
	first = decodeBody(t, res)
	res.Body.Close()
	currentReply := tokenString(first["updated_at_token"])
	if currentReply == replyToken {
		t.Fatalf("quick reply token did not advance: %q", replyToken)
	}
	assertConflict(t, doJSON(t, http.MethodPut, ts.URL+"/quickreplies/Hello",
		`{"text":"stale","expected_updated_at":"`+replyToken+`"}`),
		"quick reply", "updated_at_token", currentReply)

	// lorebook book (whole-book PUT)
	res = doJSON(t, http.MethodPost, ts.URL+"/lorebook?scope=user&lorebook=Notes",
		`{"entries":{"gate":{"description":"The gate is sealed."}}}`)
	bookBody := decodeBody(t, res)
	res.Body.Close()
	book := bookBody["id"].(string)
	bookURL := ts.URL + "/lorebook?scope=user&lorebook=" + book
	bookToken := readToken(t, bookURL, "updated_at_token")
	res = doJSON(t, http.MethodPut, bookURL,
		`{"entries":{"gate":{"description":"Rewritten."}},"expected_updated_at":"`+bookToken+`"}`)
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		t.Fatalf("put book with token = %d", res.StatusCode)
	}
	first = decodeBody(t, res)
	res.Body.Close()
	currentBook := tokenString(first["updated_at_token"])
	if currentBook == bookToken {
		t.Fatalf("book token did not advance: %q", bookToken)
	}
	assertConflict(t, doJSON(t, http.MethodPut, bookURL,
		`{"entries":{"gate":{"description":"stale"}},"expected_updated_at":"`+bookToken+`"}`),
		"lorebook", "updated_at_token", currentBook)

	// lorebook entry (single-entry PUT)
	entryURL := ts.URL + "/lorebook/entry?scope=user&lorebook=" + book + "&entry=gate"
	entryToken := readToken(t, entryURL, "updated_at_token")
	res = doJSON(t, http.MethodPut, entryURL,
		`{"description":"Entry edit.","expected_updated_at":"`+entryToken+`"}`)
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		t.Fatalf("put entry with token = %d", res.StatusCode)
	}
	first = decodeBody(t, res)
	res.Body.Close()
	currentEntry := tokenString(first["updated_at_token"])
	if currentEntry == entryToken {
		t.Fatalf("entry token did not advance: %q", entryToken)
	}
	assertConflict(t, doJSON(t, http.MethodPut, entryURL,
		`{"description":"stale","expected_updated_at":"`+entryToken+`"}`),
		"lorebook entry", "updated_at_token", currentEntry)

	// universe (card envelope token)
	res = doJSON(t, http.MethodPut, ts.URL+"/universes/TokenWorld",
		`{"name":"TokenWorld","instructions":[{"name":"rules","instructions":"Be kind."}]}`)
	universeBody := decodeBody(t, res)
	res.Body.Close()
	universeName := universeBody["name"].(string)
	universeURL := ts.URL + "/universes/" + universeName
	universeToken := readToken(t, universeURL, "updated_at")
	card := `{"name":"` + universeName + `","note":"edited","instructions":[{"name":"rules","instructions":"Be kind."}],"expected_updated_at":"` + universeToken + `"}`
	res = doJSON(t, http.MethodPut, universeURL+"?overwrite=true", card)
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		t.Fatalf("put universe with token = %d", res.StatusCode)
	}
	first = decodeBody(t, res)
	res.Body.Close()
	currentUniverse := tokenString(first["updated_at"])
	if currentUniverse == universeToken {
		t.Fatalf("universe token did not advance: %q", universeToken)
	}
	staleCard := `{"name":"` + universeName + `","note":"stale","instructions":[{"name":"rules","instructions":"Be kind."}],"expected_updated_at":"` + universeToken + `"}`
	assertConflict(t, doJSON(t, http.MethodPut, universeURL+"?overwrite=true", staleCard),
		"universe", "updated_at", currentUniverse)

	// character (integer revision token)
	res = doJSON(t, http.MethodPost, ts.URL+"/characters",
		`{"name":"Mira","description":{"content":"A scout."}}`)
	charBody := decodeBody(t, res)
	res.Body.Close()
	charURL := ts.URL + "/characters/" + strconv.FormatInt(int64(charBody["id"].(float64)), 10)
	charToken := readToken(t, charURL, "updated_at")
	res = doJSON(t, http.MethodPatch, charURL,
		`{"name":"Mira","description":{"content":"Edited."},"expected_updated_at":"`+charToken+`"}`)
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		t.Fatalf("patch character with token = %d", res.StatusCode)
	}
	first = decodeBody(t, res)
	res.Body.Close()
	currentChar := tokenString(first["updated_at"])
	if currentChar == charToken {
		t.Fatalf("character revision did not advance: %q", charToken)
	}
	assertConflict(t, doJSON(t, http.MethodPatch, charURL,
		`{"name":"Mira","description":{"content":"stale"},"expected_updated_at":"`+charToken+`"}`),
		"character", "updated_at", currentChar)

	// promptbook (integer revision token)
	res = doJSON(t, http.MethodPut, ts.URL+"/promptbook/style", `{"text":"Write tersely."}`)
	promptBody := decodeBody(t, res)
	res.Body.Close()
	promptURL := ts.URL + "/promptbook/" + promptBody["name"].(string)
	promptToken := readToken(t, promptURL, "updated_at")
	res = doJSON(t, http.MethodPut, promptURL,
		`{"text":"Write vividly.","expected_updated_at":"`+promptToken+`"}`)
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		t.Fatalf("put promptbook with token = %d", res.StatusCode)
	}
	first = decodeBody(t, res)
	res.Body.Close()
	currentPrompt := tokenString(first["updated_at"])
	if currentPrompt == promptToken {
		t.Fatalf("promptbook revision did not advance: %q", promptToken)
	}
	assertConflict(t, doJSON(t, http.MethodPut, promptURL,
		`{"text":"stale","expected_updated_at":"`+promptToken+`"}`),
		"promptbook entry", "updated_at", currentPrompt)

	// A non-numeric character revision is a validation error, not a 409.
	if r := doJSON(t, http.MethodPatch, charURL,
		`{"name":"Mira","description":{"content":"x"},"expected_updated_at":"not-a-token"}`); r.StatusCode != http.StatusBadRequest {
		r.Body.Close()
		t.Fatalf("garbage character token = %d, want 400", r.StatusCode)
	} else {
		r.Body.Close()
	}
}
