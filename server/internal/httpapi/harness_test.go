package httpapi_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/auth"
	"chronicles-decree/server/internal/backup"
	"chronicles-decree/server/internal/companion"
	"chronicles-decree/server/internal/config"
	"chronicles-decree/server/internal/defaults"
	"chronicles-decree/server/internal/httpapi"
	"chronicles-decree/server/internal/modelinfo"
	"chronicles-decree/server/internal/space"
	"chronicles-decree/server/internal/statichost"
	"chronicles-decree/server/internal/storage"
	"chronicles-decree/server/internal/syscontrol"
	"chronicles-decree/server/internal/tokenizer"
)

type harnessOptions struct {
	overrides        map[string]any
	systemConfig     map[string]any
	trustedProxy     httpapi.ProxyTrust
	noStatic         bool
	logger           *slog.Logger
	clock            func() time.Time
	authPolicy       *auth.Policy
	companionEnabled bool
}

type testHarness struct {
	t           *testing.T
	dataDir     string
	themesDir   string
	defaultsDir string
	sysDB       *storage.DB
	defs        *defaults.Manager
	sysCfg      *config.SystemConfig
	resolver    *config.Resolver
	authMgr     *auth.Manager
	spaces      *space.Manager
	edge        *httpapi.Server
	ts          *httptest.Server
}

func newHarness(t *testing.T, opts harnessOptions) *testHarness {
	t.Helper()
	tmp := t.TempDir()
	dataDir := filepath.Join(tmp, "data")
	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		t.Fatalf("mkdir data: %v", err)
	}
	defaultsDir, err := filepath.Abs(filepath.Join("..", "..", "defaults"))
	if err != nil {
		t.Fatalf("abs defaults: %v", err)
	}
	defs, err := defaults.Load(defaultsDir)
	if err != nil {
		t.Fatalf("load defaults: %v", err)
	}
	themesDir := filepath.Join(tmp, "themes")
	writeThemeFixtures(t, themesDir)

	sysDB, err := storage.Open(context.Background(), filepath.Join(dataDir, "App_Core.db"), storage.System)
	if err != nil {
		t.Fatalf("open system db: %v", err)
	}
	appCat, ok := defs.Catalog("app")
	if !ok {
		t.Fatalf("app catalog missing")
	}
	clock := opts.clock
	if clock == nil {
		clock = time.Now
	}
	sysCfg := config.NewSystemConfig(sysDB, clock, appCat.Schema)
	resolver := config.NewResolver(defs, sysCfg, opts.overrides)
	if len(opts.systemConfig) > 0 {
		if _, err := sysCfg.Patch(context.Background(), 0, opts.systemConfig, nil); err != nil {
			t.Fatalf("seed system config: %v", err)
		}
	}
	authPolicy := auth.Policy{PBKDF2Iterations: 1000}
	if opts.authPolicy != nil {
		authPolicy = *opts.authPolicy
		if authPolicy.PBKDF2Iterations == 0 {
			authPolicy.PBKDF2Iterations = 1000
		}
	}
	modeReader := func(ctx context.Context) (string, error) {
		raw, ok, err := resolver.ApplicationValue(ctx, "auth.mode")
		if err != nil {
			return "", err
		}
		mode, isString := raw.(string)
		if !ok || !isString || mode == "" {
			return "", fmt.Errorf("auth.mode must be a non-empty string")
		}
		return mode, nil
	}
	authMgr, err := auth.Open(sysDB, authPolicy, clock, modeReader)
	if err != nil {
		t.Fatalf("open auth: %v", err)
	}
	defaultAuthMode := "single"
	if v, ok := config.GetPath(appCat.Values, "auth.mode"); ok {
		if s, ok := v.(string); ok && s != "" {
			defaultAuthMode = s
		}
	}
	effectiveMode := func(tree map[string]any) string {
		if v, ok := config.GetPath(tree, "auth.mode"); ok {
			if s, ok := v.(string); ok && s != "" {
				return s
			}
		}
		return defaultAuthMode
	}
	sysCfg.AddPatchValidator(func(pctx context.Context, tx storage.Tx, current, prospective map[string]any) error {
		meta := config.PatchMetaFromContext(pctx)
		if err := authMgr.ApplyModeSwitchTx(pctx, tx, effectiveMode(current), effectiveMode(prospective), meta.ActorID, meta.SingleAccountID); err != nil {
			return err
		}
		if raw, ok := config.GetPath(prospective, "http.trusted_proxies"); ok {
			if err := httpapi.ValidateTrustedProxiesValue(raw); err != nil {
				return err
			}
		}
		return nil
	})
	initialValues, err := resolver.Application(context.Background())
	if err != nil {
		t.Fatalf("resolve application config: %v", err)
	}
	trustedProxy := opts.trustedProxy
	if trustedProxy == nil {
		trustedProxy, err = httpapi.ProxyTrustFromValues(initialValues)
		if err != nil {
			t.Fatalf("trusted proxy config: %v", err)
		}
	}
	logger := opts.logger
	if logger == nil {
		logger = slog.New(slog.NewTextHandler(io.Discard, nil))
	}
	modelInfo := modelinfo.New(dataDir, http.DefaultClient, clock)
	tokFactory := tokenizer.NewFactory()
	spaces := space.NewManager(dataDir, defs, clock, space.Options{
		ModelInfo: modelInfo,
		Tokenizer: tokFactory,
	})
	comp := companion.New(companion.Config{Enabled: opts.companionEnabled, DataDir: dataDir, Script: "/fake/companion.py"}, clock, func(format string, args ...any) {
		logger.Info(fmt.Sprintf(format, args...))
	})
	backupMgr := backup.New(dataDir, sysDB, spaces, backup.Options{
		AppVersion: "test-build",
		Clock:      clock,
	})
	sys := syscontrol.New("test-build", "127.0.0.1:0", clock)
	sys.SetCompanionStatus(comp.Status)
	sys.SetCompressionStatus(func() syscontrol.CompressionStatus {
		return syscontrol.CompressionStatus{Provider: "auto", Enabled: true, Ready: false}
	})
	sys.SetPendingRestore(func() (any, bool, error) {
		p, ok, err := backupMgr.Pending()
		if err != nil || !ok {
			return nil, false, err
		}
		return p, true, nil
	})

	deps := httpapi.Deps{
		Auth:          authMgr,
		Spaces:        spaces,
		SystemConfig:  sysCfg,
		Resolver:      resolver,
		Defaults:      defs,
		ModelInfo:     modelInfo,
		Prompt:        httpapi.DefaultPromptDeps(),
		Backup:        backupMgr,
		SysControl:    sys,
		Companion:     comp,
		Version:       "test-build",
		Clock:         clock,
		Logger:        logger,
		TrustedProxy:  trustedProxy,
		ConfigEffects: config.DefaultAppConfigEffects(),
	}
	if !opts.noStatic {
		deps.Static = statichost.New(statichost.Config{
			Root:     themesDir,
			Default:  "default",
			Fallback: true,
		})
	}
	edge := httpapi.NewServer(deps)
	ts := httptest.NewServer(edge.Handler())

	h := &testHarness{
		t:           t,
		dataDir:     dataDir,
		themesDir:   themesDir,
		defaultsDir: defaultsDir,
		sysDB:       sysDB,
		defs:        defs,
		sysCfg:      sysCfg,
		resolver:    resolver,
		authMgr:     authMgr,
		spaces:      spaces,
		edge:        edge,
		ts:          ts,
	}
	t.Cleanup(func() {
		ts.Close()
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = spaces.Close(ctx)
		_ = sysDB.Close()
	})
	return h
}

func writeThemeFixtures(t *testing.T, themesDir string) {
	t.Helper()
	files := map[string]string{
		"default/index.html":               "<!doctype html><title>default-index</title>",
		"default/assets/index-AbCd1234.js": "console.log('default');",
		"alt/index.html":                   "<!doctype html><title>alt-index</title>",
		"admin/index.html":                 "<!doctype html><title>admin-theme-index</title>",
	}
	for rel, content := range files {
		p := filepath.Join(themesDir, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatalf("mkdir theme fixture: %v", err)
		}
		if err := os.WriteFile(p, []byte(content), 0o644); err != nil {
			t.Fatalf("write theme fixture: %v", err)
		}
	}
}

func newJarClient(t *testing.T) *http.Client {
	t.Helper()
	jar, err := cookiejar.New(nil)
	if err != nil {
		t.Fatalf("cookiejar: %v", err)
	}
	return &http.Client{Jar: jar}
}

func newRawClient() *http.Client { return &http.Client{} }

type apiResponse struct {
	Status  int
	Header  http.Header
	Cookies []*http.Cookie
	Body    []byte
}

func (r *apiResponse) expect(t *testing.T, status int) *apiResponse {
	t.Helper()
	if r.Status != status {
		t.Fatalf("status = %d, want %d; body=%s", r.Status, status, string(r.Body))
	}
	return r
}

func (r *apiResponse) decode(t *testing.T, v any) {
	t.Helper()
	if err := json.Unmarshal(r.Body, v); err != nil {
		t.Fatalf("decode response %q: %v", string(r.Body), err)
	}
}

func (r *apiResponse) mapBody(t *testing.T) map[string]any {
	t.Helper()
	var m map[string]any
	r.decode(t, &m)
	return m
}

func mergeHeaders(extra []map[string]string) map[string]string {
	out := map[string]string{}
	for _, m := range extra {
		for k, v := range m {
			out[k] = v
		}
	}
	return out
}

func (h *testHarness) request(t *testing.T, client *http.Client, method, path string, body []byte, contentType string, headers map[string]string) *apiResponse {
	t.Helper()
	var rdr io.Reader
	if body != nil {
		rdr = bytes.NewReader(body)
	}
	req, err := http.NewRequest(method, h.ts.URL+path, rdr)
	if err != nil {
		t.Fatalf("new request: %v", err)
	}
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	for k, v := range headers {
		if strings.EqualFold(k, "Host") {
			req.Host = v
			continue
		}
		req.Header.Set(k, v)
	}
	resp, err := client.Do(req)
	if err != nil {
		t.Fatalf("%s %s: %v", method, path, err)
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("read response: %v", err)
	}
	return &apiResponse{
		Status:  resp.StatusCode,
		Header:  resp.Header.Clone(),
		Cookies: resp.Cookies(),
		Body:    data,
	}
}

// jsonReq sends an optional JSON body with Content-Type: application/json.
func (h *testHarness) jsonReq(t *testing.T, client *http.Client, method, path string, body any, headerSets ...map[string]string) *apiResponse {
	t.Helper()
	headers := mergeHeaders(headerSets)
	var data []byte
	contentType := ""
	if body != nil {
		var err error
		data, err = json.Marshal(body)
		if err != nil {
			t.Fatalf("marshal body: %v", err)
		}
		contentType = "application/json"
	}
	return h.request(t, client, method, path, data, contentType, headers)
}

// setupAdmin performs first-account setup and returns the decoded session.
func (h *testHarness) setupAdmin(t *testing.T, client *http.Client, headerSets ...map[string]string) testSession {
	t.Helper()
	resp := h.jsonReq(t, client, http.MethodPost, "/auth/setup", map[string]any{
		"username": "admin",
		"password": "password123",
	}, headerSets...)
	resp.expect(t, http.StatusOK)
	var sess testSession
	resp.decode(t, &sess)
	return sess
}

// patchAuthMode sends a system-config auth.mode patch with the current
// revision, optionally selecting the single-mode admin for multi -> single.
func (h *testHarness) patchAuthMode(t *testing.T, client *http.Client, mode, singleAccountID string) *apiResponse {
	t.Helper()
	resp := h.jsonReq(t, client, http.MethodGet, "/admin/system-config", nil)
	resp.expect(t, http.StatusOK)
	var cfg struct {
		Revision int64 `json:"revision"`
	}
	resp.decode(t, &cfg)
	body := map[string]any{
		"expected_revision": cfg.Revision,
		"patch":             map[string]any{"auth": map[string]any{"mode": mode}},
	}
	if singleAccountID != "" {
		body["single_account_id"] = singleAccountID
	}
	return h.jsonReq(t, client, http.MethodPatch, "/admin/system-config", body)
}

// switchToMulti switches the test harness from single to multi mode.
func (h *testHarness) switchToMulti(t *testing.T, client *http.Client) {
	t.Helper()
	resp := h.patchAuthMode(t, client, "multi", "")
	resp.expect(t, http.StatusOK)
}

// login logs in an existing account and returns the decoded session.
func (h *testHarness) login(t *testing.T, client *http.Client, username, password string, headerSets ...map[string]string) testSession {
	t.Helper()
	resp := h.jsonReq(t, client, http.MethodPost, "/auth/login", map[string]any{
		"username": username,
		"password": password,
	}, headerSets...)
	resp.expect(t, http.StatusOK)
	var sess testSession
	resp.decode(t, &sess)
	return sess
}

func cookieValues(resp *apiResponse) map[string]string {
	out := map[string]string{}
	for _, c := range resp.Cookies {
		if c.Value != "" {
			out[c.Name] = c.Value
		}
	}
	return out
}

func cookieHeader(values map[string]string, names ...string) string {
	parts := make([]string, 0, len(names))
	for _, name := range names {
		if v, ok := values[name]; ok && v != "" {
			parts = append(parts, name+"="+v)
		}
	}
	return strings.Join(parts, "; ")
}

func rawSetCookies(resp *apiResponse) string {
	return strings.Join(resp.Header.Values("Set-Cookie"), "\n")
}

type testAccount struct {
	ID          string `json:"id"`
	Username    string `json:"username"`
	IsAdmin     bool   `json:"is_admin"`
	Active      bool   `json:"active"`
	HasPassword bool   `json:"has_password"`
	CreatedAt   int64  `json:"created_at"`
	UpdatedAt   int64  `json:"updated_at"`
	Revision    int64  `json:"revision"`
}

type testSession struct {
	Account          testAccount `json:"account"`
	AccessExpiresAt  int64       `json:"access_expires_at"`
	RefreshExpiresAt int64       `json:"refresh_expires_at"`
}

type accountEnvelope struct {
	Account testAccount `json:"account"`
}

type testError struct {
	Error      string          `json:"error"`
	Code       string          `json:"code"`
	Detail     string          `json:"detail"`
	RequestID  string          `json:"request_id"`
	RetryAfter int             `json:"retry_after"`
	Current    json.RawMessage `json:"current"`
	Limit      json.RawMessage `json:"limit"`
}

func (r *apiResponse) errorBody(t *testing.T) testError {
	t.Helper()
	var e testError
	r.decode(t, &e)
	if e.Error == "" || e.Code == "" {
		t.Fatalf("error envelope missing error/code: %s", string(r.Body))
	}
	return e
}

func (h *testHarness) userDir(accountID string) string {
	return filepath.Join(h.dataDir, "users", accountID)
}

func fmtCookieHeader(cookies map[string]string) string {
	var parts []string
	for _, name := range []string{"cd_access", "cd_refresh", "cd_device"} {
		if v := cookies[name]; v != "" {
			parts = append(parts, fmt.Sprintf("%s=%s", name, v))
		}
	}
	return strings.Join(parts, "; ")
}
