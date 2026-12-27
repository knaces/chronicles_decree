package chatgpt

import (
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/secrets"
	"chronicles-decree/server/internal/storage"
)

var b64 = base64.RawURLEncoding

// fakeOpenAI answers like OpenAI's sign-in: one-time codes bound to PKCE and
// the return address, and refresh tokens that work once.
type fakeOpenAI struct {
	t   *testing.T
	key *rsa.PrivateKey
	srv *httptest.Server

	mu        sync.Mutex
	codes     map[string]url.Values
	refresh   string
	serial    int
	refreshes int
	revoked   []string
	scope     string
	refusal   string // error code for the next token requests
	revokeAs  int
	subject   string
	nonce     string // replaces the nonce when set
	alg       string
}

func (f *fakeOpenAI) idToken(client, nonce string) string {
	part := func(v any) string {
		raw, _ := json.Marshal(v)
		return b64.EncodeToString(raw)
	}
	text := part(map[string]any{"alg": f.alg, "kid": "k1"}) + "." + part(map[string]any{
		"iss": f.srv.URL, "sub": f.subject, "aud": client, "exp": 1 << 40, "nonce": nonce, "email": "someone@example.test",
	})
	sum := sha256.Sum256([]byte(text))
	signature, err := rsa.SignPKCS1v15(rand.Reader, f.key, crypto.SHA256, sum[:])
	if err != nil {
		f.t.Error(err)
	}
	return text + "." + b64.EncodeToString(signature)
}

// approve plays the user at OpenAI's page and returns where the browser goes.
func (f *fakeOpenAI) approve(page string) string {
	f.t.Helper()
	u, err := url.Parse(page)
	if err != nil {
		f.t.Fatal(err)
	}
	q := u.Query()
	f.mu.Lock()
	defer f.mu.Unlock()
	f.serial++
	code := fmt.Sprintf("code-%d", f.serial)
	client := q.Get("client_id")
	if client == newClient {
		client = "client-1"
	}
	q.Set("client_id", client)
	f.codes[code] = q
	back := url.Values{"code": {code}, "state": {q.Get("state")}, "client_id": {client}, "iss": {f.srv.URL}}
	return q.Get("redirect_uri") + "?" + back.Encode()
}

func (f *fakeOpenAI) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	_ = r.ParseForm()
	refuse := func(code string) {
		w.WriteHeader(http.StatusBadRequest)
		_, _ = fmt.Fprintf(w, `{"error":%q}`, code)
	}
	switch r.URL.Path {
	case "/keys":
		_ = json.NewEncoder(w).Encode(map[string]any{"keys": []any{map[string]any{
			"kty": "RSA", "kid": "k1", "n": b64.EncodeToString(f.key.N.Bytes()),
			"e": b64.EncodeToString(big.NewInt(int64(f.key.E)).Bytes()),
		}}})
	case "/revoke":
		f.revoked = append(f.revoked, r.Form.Get("token"))
		w.WriteHeader(f.revokeAs)
	case "/token":
		if f.refusal != "" {
			refuse(f.refusal)
			return
		}
		answer := map[string]any{"expires_in": 3600, "scope": f.scope}
		if r.Form.Get("grant_type") == "refresh_token" {
			f.refreshes++
			if r.Form.Get("refresh_token") != f.refresh {
				refuse("refresh_token_reused")
				return
			}
		} else {
			asked, ok := f.codes[r.Form.Get("code")]
			delete(f.codes, r.Form.Get("code"))
			sum := sha256.Sum256([]byte(r.Form.Get("code_verifier")))
			if !ok || b64.EncodeToString(sum[:]) != asked.Get("code_challenge") ||
				r.Form.Get("redirect_uri") != asked.Get("redirect_uri") || r.Form.Get("client_id") != asked.Get("client_id") {
				refuse("invalid_grant")
				return
			}
			nonce := asked.Get("nonce")
			if f.nonce != "" {
				nonce = f.nonce
			}
			answer["id_token"] = f.idToken(asked.Get("client_id"), nonce)
		}
		f.serial++
		f.refresh = fmt.Sprintf("refresh-%d", f.serial)
		answer["access_token"] = fmt.Sprintf("access-%d", f.serial)
		answer["refresh_token"] = f.refresh
		_ = json.NewEncoder(w).Encode(answer)
	default:
		http.NotFound(w, r)
	}
}

type testClock struct {
	mu  sync.Mutex
	now time.Time
}

func (c *testClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *testClock) add(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.now = c.now.Add(d)
}

var testKey = sync.OnceValue(func() *rsa.PrivateKey {
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		panic(err)
	}
	return key
})

func setup(t *testing.T) (*Manager, *fakeOpenAI, *testClock, *secrets.Manager) {
	t.Helper()
	dir := t.TempDir()
	db, err := storage.Open(context.Background(), filepath.Join(dir, "profile.db"), storage.Profile)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	clock := &testClock{now: time.Unix(1_800_000_000, 0)}
	sec, err := secrets.New(db, filepath.Join(dir, "secret.key"), clock.Now)
	if err != nil {
		t.Fatal(err)
	}
	f := &fakeOpenAI{
		t: t, key: testKey(), codes: map[string]url.Values{},
		scope: scopes, revokeAs: http.StatusOK, subject: "user-1", alg: "RS256",
	}
	f.srv = httptest.NewServer(f)
	t.Cleanup(f.srv.Close)
	m := New(sec, clock.Now)
	m.Endpoints = Endpoints{
		Issuer: f.srv.URL, Authorize: f.srv.URL + "/authorize", Token: f.srv.URL + "/token",
		Revoke: f.srv.URL + "/revoke", Keys: f.srv.URL + "/keys", API: f.srv.URL + "/v1",
	}
	t.Cleanup(m.Close)
	return m, f, clock, sec
}

func signIn(t *testing.T, m *Manager, f *fakeOpenAI, name string) string {
	t.Helper()
	a, err := m.Start(context.Background(), name)
	if err != nil {
		t.Fatal(err)
	}
	done, err := m.Finish(context.Background(), a.ID, f.approve(a.URL))
	if err != nil || done.State != StateDone {
		t.Fatalf("finish = %+v, %v", done, err)
	}
	return done.SecretName
}

func TestSignInOnThisComputer(t *testing.T) {
	m, f, _, _ := setup(t)
	ctx := context.Background()
	a, err := m.Start(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	page, _ := url.Parse(a.URL)
	q := page.Query()
	if q.Get("client_id") != newClient || q.Get("agent_name_hint") != appName || q.Get("resource") != m.Endpoints.API ||
		!strings.HasPrefix(q.Get("ext_agent_host_id"), "urn:uuid:") || q.Get("code_challenge_method") != "S256" ||
		!strings.HasPrefix(q.Get("redirect_uri"), "http://127.0.0.1:") {
		t.Fatalf("sign-in page = %s", a.URL)
	}
	res, err := http.Get(f.approve(a.URL))
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(res.Body)
	_ = res.Body.Close()
	if !strings.Contains(string(body), "You are signed in") {
		t.Fatalf("page = %s", body)
	}
	done, err := m.Status(a.ID)
	if err != nil || done.State != StateDone {
		t.Fatalf("status = %+v, %v", done, err)
	}
	list, err := m.List(ctx)
	if err != nil || len(list) != 1 || !list[0].SignedIn || !list[0].PlanAllowed || list[0].Email != "someone@example.test" {
		t.Fatalf("list = %+v, %v", list, err)
	}
	if token, err := m.Token(ctx, done.SecretName); err != nil || token != "access-2" {
		t.Fatalf("token = %q, %v", token, err)
	}
}

func TestFinishRefusesWhatIsNotItsOwn(t *testing.T) {
	m, f, _, _ := setup(t)
	ctx := context.Background()
	a, err := m.Start(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	back := f.approve(a.URL)
	for _, address := range []string{"", "https://example.test/", strings.Replace(back, "state=", "state=x", 1)} {
		if _, err := m.Finish(ctx, a.ID, address); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("%q: err = %v", address, err)
		}
	}
	if got, err := m.Finish(ctx, a.ID, back); err != nil || got.State != StateDone {
		t.Fatalf("a wrong address ended the attempt: %+v, %v", got, err)
	}

	newer, err := m.Start(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := m.Status(a.ID); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("the earlier attempt lives on: %v", err)
	}
	m.Cancel(newer.ID)
	if _, err := m.Finish(ctx, newer.ID, f.approve(newer.URL)); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("a cancelled attempt finished: %v", err)
	}
}

func TestSignInFailuresKeepNothing(t *testing.T) {
	for name, tc := range map[string]struct {
		change func(*fakeOpenAI)
		edit   func(string) string
		says   string
	}{
		"declined": {edit: func(s string) string { return strings.Replace(s, "code=", "error=access_denied&x=", 1) }, says: "declined"},
		"nonce":    {change: func(f *fakeOpenAI) { f.nonce = "other" }, says: "did not work"},
		"alg":      {change: func(f *fakeOpenAI) { f.alg = "none" }, says: "did not work"},
		"issuer":   {edit: func(s string) string { return strings.Replace(s, "iss=", "iss=x", 1) }, says: "did not work"},
		"refused":  {change: func(f *fakeOpenAI) { f.refusal = "invalid_grant" }, says: "did not work"},
		"signature": {change: func(f *fakeOpenAI) {
			f.key, _ = rsa.GenerateKey(rand.Reader, 2048)
			other := testKey()
			f.srv.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/keys" {
					f.ServeHTTP(w, r)
					return
				}
				_, _ = fmt.Fprintf(w, `{"keys":[{"kty":"RSA","kid":"k1","n":%q,"e":"AQAB"}]}`, b64.EncodeToString(other.N.Bytes()))
			})
		}, says: "did not work"},
	} {
		t.Run(name, func(t *testing.T) {
			m, f, _, _ := setup(t)
			if tc.change != nil {
				tc.change(f)
			}
			a, err := m.Start(context.Background(), "")
			if err != nil {
				t.Fatal(err)
			}
			back := f.approve(a.URL)
			if tc.edit != nil {
				back = tc.edit(back)
			}
			got, err := m.Finish(context.Background(), a.ID, back)
			if err != nil || got.State != StateFailed || !strings.Contains(got.Error, tc.says) {
				t.Fatalf("finish = %+v, %v", got, err)
			}
			if list, _ := m.List(context.Background()); len(list) != 0 {
				t.Fatalf("list = %+v", list)
			}
		})
	}
}

func TestTokenIsRenewedOnceForAllCalls(t *testing.T) {
	m, f, clock, _ := setup(t)
	name := signIn(t, m, f, "")
	clock.add(58 * time.Minute)
	var wg sync.WaitGroup
	got := make([]string, 8)
	for i := range got {
		wg.Add(1)
		go func() {
			defer wg.Done()
			got[i], _ = m.Token(context.Background(), name)
		}()
	}
	wg.Wait()
	for _, token := range got {
		if token != "access-3" {
			t.Fatalf("tokens = %v", got)
		}
	}
	if f.refreshes != 1 {
		t.Fatalf("refreshes = %d", f.refreshes)
	}

	// A passing failure keeps the token that is still good, then the sign-in.
	clock.add(57 * time.Minute)
	f.refusal = "server_error"
	if token, err := m.Token(context.Background(), name); err != nil || token != "access-3" {
		t.Fatalf("token = %q, %v", token, err)
	}
	clock.add(10 * time.Minute)
	if _, err := m.Token(context.Background(), name); !apperr.Is(err, apperr.CodeUpstream) {
		t.Fatalf("err = %v", err)
	}
	f.refusal = ""
	if token, err := m.Token(context.Background(), name); err != nil || token != "access-4" {
		t.Fatalf("token = %q, %v", token, err)
	}

	clock.add(2 * time.Hour)
	f.refusal = "invalid_grant"
	for range 2 {
		if _, err := m.Token(context.Background(), name); !apperr.Is(err, apperr.CodeNotConfigured) {
			t.Fatalf("err = %v", err)
		}
	}
	if list, _ := m.List(context.Background()); len(list) != 1 || list[0].SignedIn {
		t.Fatalf("list = %+v", list)
	}
}

func TestPlanNotAllowedAsksAgain(t *testing.T) {
	m, f, _, _ := setup(t)
	f.scope = "openid profile email offline_access"
	name := signIn(t, m, f, "")
	if _, err := m.Token(context.Background(), name); !apperr.Is(err, apperr.CodeNotConfigured) {
		t.Fatalf("err = %v", err)
	}
	again, err := m.Start(context.Background(), name)
	if err != nil {
		t.Fatal(err)
	}
	page, _ := url.Parse(again.URL)
	if q := page.Query(); q.Get("prompt") != "consent" || q.Get("client_id") != "client-1" || q.Has("agent_name_hint") {
		t.Fatalf("sign-in page = %s", again.URL)
	}
}

func TestSignOutAndBack(t *testing.T) {
	m, f, _, sec := setup(t)
	ctx := context.Background()
	name := signIn(t, m, f, "")
	last := f.refresh
	if confirmed, err := m.SignOut(ctx, name, nil); err != nil || !confirmed || len(f.revoked) != 1 || f.revoked[0] != last {
		t.Fatalf("sign out = %v, %v, revoked %v", confirmed, err, f.revoked)
	}
	if text, _, _ := sec.Decrypt(ctx, name); strings.Contains(text, "access-") || strings.Contains(text, "refresh-") {
		t.Fatalf("tokens were kept")
	}
	if _, err := m.Token(ctx, name); !apperr.Is(err, apperr.CodeNotConfigured) {
		t.Fatalf("err = %v", err)
	}
	if back := signIn(t, m, f, name); back != name {
		t.Fatalf("signed in as %s, want %s", back, name)
	}

	// Another account does not take over the name.
	a, err := m.Start(ctx, name)
	if err != nil {
		t.Fatal(err)
	}
	f.subject = "user-2"
	if got, err := m.Finish(ctx, a.ID, f.approve(a.URL)); err != nil || got.State != StateFailed || !strings.Contains(got.Error, "another ChatGPT account") {
		t.Fatalf("finish = %+v, %v", got, err)
	}

	f.revokeAs = http.StatusInternalServerError
	removed := ""
	confirmed, err := m.SignOut(ctx, name, func(ctx context.Context, name string) error {
		removed = name
		return sec.Delete(ctx, name, nil)
	})
	if err != nil || confirmed || removed != name {
		t.Fatalf("sign out = %v, %v, removed %q", confirmed, err, removed)
	}
	if list, _ := m.List(ctx); len(list) != 0 {
		t.Fatalf("list = %+v", list)
	}
}
