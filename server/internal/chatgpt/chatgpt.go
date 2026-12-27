// Package chatgpt signs a user in to ChatGPT so that requests are paid by their
// plan: OpenAI's "Sign in with ChatGPT" for locally hosted apps. It owns the
// OAuth steps, the token refresh and the sign-out; the tokens are kept as
// secrets and leave the package only as an access token for one call. Design:
// server/docs/chatgpt-plan.md.
package chatgpt

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/secrets"
)

// Endpoints are the addresses of the sign-in and of the API the tokens are for.
type Endpoints struct {
	Issuer    string
	Authorize string
	Token     string
	Revoke    string
	Keys      string
	API       string
}

// OpenAI are the addresses of OpenAI's discovery document and API.
var OpenAI = Endpoints{
	Issuer:    "https://auth.openai.com",
	Authorize: "https://auth.openai.com/api/accounts/authorize",
	Token:     "https://auth.openai.com/api/accounts/oauth/token",
	Revoke:    "https://auth.openai.com/api/accounts/oauth/revoke",
	Keys:      "https://auth.openai.com/.well-known/jwks.json",
	API:       "https://api.openai.com/v1",
}

const (
	appName = "Chronicles Decree"
	// newClient registers this app for an account on its first sign-in.
	newClient = "dynamic_agent_client"
	planScope = "chatgpt.tokens.use.direct"
	scopes    = "openid profile email offline_access resource.invoke " + planScope

	// secretPrefix marks the secrets of this package. hostSecret names this
	// installation to OpenAI and is kept over all sign-ins.
	secretPrefix = "chatgpt:"
	hostSecret   = secretPrefix + "host"

	// refreshAhead is how long before its end an access token is replaced.
	refreshAhead = 5 * time.Minute
	callPatience = 20 * time.Second
)

// IsSecret reports whether a secret belongs to this package: it holds a whole
// sign-in, not a key to send.
func IsSecret(name string) bool { return strings.HasPrefix(strings.TrimSpace(name), secretPrefix) }

// SignIn is what may be shown of a sign-in.
type SignIn struct {
	SecretName string
	Email      string
	// SignedIn is false after signing out or when OpenAI ended the session.
	SignedIn bool
	// PlanAllowed is whether the user let this app use their plan.
	PlanAllowed bool
}

// record is a sign-in as it is stored, encrypted, in one secret.
type record struct {
	Email        string   `json:"email"`
	Subject      string   `json:"subject"`
	ClientID     string   `json:"client_id"`
	IDToken      string   `json:"id_token,omitempty"`
	AccessToken  string   `json:"access_token,omitempty"`
	RefreshToken string   `json:"refresh_token,omitempty"`
	Scopes       []string `json:"scopes,omitempty"`
	ExpiresAt    int64    `json:"expires_at,omitempty"` // unix seconds
}

func (r *record) planAllowed() bool { return slices.Contains(r.Scopes, planScope) }

func (r *record) clearTokens() {
	r.IDToken, r.AccessToken, r.RefreshToken, r.Scopes, r.ExpiresAt = "", "", "", nil, 0
}

func (r *record) view(name string) SignIn {
	return SignIn{SecretName: name, Email: r.Email, SignedIn: r.RefreshToken != "", PlanAllowed: r.planAllowed()}
}

// Manager owns the ChatGPT sign-ins of one space.
type Manager struct {
	Endpoints Endpoints

	sec   *secrets.Manager
	clock func() time.Time
	http  *http.Client

	// tokens is held while a sign-in is read and replaced: a refresh token
	// works once, so two calls must not use the same one.
	tokens sync.Mutex

	attempts sync.Mutex
	attempt  *attempt
}

// New builds the manager over the space's secrets.
func New(sec *secrets.Manager, clock func() time.Time) *Manager {
	if clock == nil {
		clock = time.Now
	}
	return &Manager{
		Endpoints: OpenAI, sec: sec, clock: clock,
		http: &http.Client{
			Timeout: callPatience,
			// A redirect would carry tokens to another address.
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}
}

// Close ends a sign-in that is waiting for the browser.
func (m *Manager) Close() {
	m.attempts.Lock()
	defer m.attempts.Unlock()
	if m.attempt != nil {
		m.attempt.close()
	}
}

func (m *Manager) load(ctx context.Context, name string) (*record, error) {
	if !IsSecret(name) || name == hostSecret {
		return nil, apperr.NotFound("ChatGPT sign-in not found")
	}
	text, _, err := m.sec.Decrypt(ctx, name)
	if apperr.Is(err, apperr.CodeNotFound) {
		return nil, apperr.NotFound("ChatGPT sign-in not found")
	}
	if err != nil {
		return nil, err
	}
	out := &record{}
	if json.Unmarshal([]byte(text), out) != nil {
		return nil, apperr.NotConfigured("the ChatGPT sign-in could not be read; sign in again")
	}
	return out, nil
}

func (m *Manager) save(ctx context.Context, name string, r *record) error {
	text, err := json.Marshal(r)
	if err != nil {
		return err
	}
	// The account label tells two sign-ins apart in the cache identity.
	_, err = m.sec.Set(ctx, name, string(text), strings.TrimPrefix(name, secretPrefix))
	return err
}

// List returns the sign-ins of the space.
func (m *Manager) List(ctx context.Context) ([]SignIn, error) {
	infos, err := m.sec.List(ctx)
	if err != nil {
		return nil, err
	}
	out := []SignIn{}
	for _, info := range infos {
		if !IsSecret(info.Name) || info.Name == hostSecret {
			continue
		}
		r, err := m.load(ctx, info.Name)
		if err != nil {
			r = &record{} // unreadable: shown as signed out
		}
		out = append(out, r.view(info.Name))
	}
	return out, nil
}

// hostID is the lasting, meaningless name OpenAI asks each installation for.
func (m *Manager) hostID(ctx context.Context) (string, error) {
	id, _, err := m.sec.Decrypt(ctx, hostSecret)
	if err == nil || !apperr.Is(err, apperr.CodeNotFound) {
		return id, err
	}
	id = "urn:uuid:" + uuid.NewString()
	_, err = m.sec.Set(ctx, hostSecret, id, "")
	return id, err
}

// Token returns an access token for one call, a new one when the old one is
// about to end.
func (m *Manager) Token(ctx context.Context, name string) (string, error) {
	m.tokens.Lock()
	defer m.tokens.Unlock()
	r, err := m.load(ctx, name)
	if apperr.Is(err, apperr.CodeNotFound) {
		return "", signInAgain()
	}
	if err != nil {
		return "", err
	}
	if r.RefreshToken == "" {
		return "", signInAgain()
	}
	if !r.planAllowed() {
		return "", apperr.NotConfigured("ChatGPT was not allowed to use your plan in this app; sign in again in the API's settings and allow it")
	}
	now := m.clock()
	if now.Add(refreshAhead).Unix() < r.ExpiresAt {
		return r.AccessToken, nil
	}
	// The old refresh token is used up once OpenAI answers, so a cancelled reply
	// must not lose the new one.
	ctx = context.WithoutCancel(ctx)
	answer, err := m.askTokens(ctx, url.Values{
		"grant_type":    {"refresh_token"},
		"client_id":     {r.ClientID},
		"refresh_token": {r.RefreshToken},
		"resource":      {m.Endpoints.API},
	})
	var refused *refusedError
	switch {
	case errors.As(err, &refused) && refused.ended():
		r.clearTokens()
		if err := m.save(ctx, name, r); err != nil {
			return "", err
		}
		return "", signInAgain()
	case err != nil && now.Unix() < r.ExpiresAt:
		return r.AccessToken, nil // still good; the next call tries again
	case err != nil:
		return "", unreachable(err)
	}
	m.take(r, answer)
	if err := m.save(ctx, name, r); err != nil {
		return "", err
	}
	return r.AccessToken, nil
}

func signInAgain() error {
	return apperr.NotConfigured("this API is not signed in to ChatGPT; sign in again in its settings")
}

func unreachable(err error) error {
	return &apperr.Error{
		Code: apperr.CodeUpstream, Message: "ChatGPT's sign-in service did not answer as expected",
		Details: map[string]any{"retryable": true}, Cause: err,
	}
}

// SignOut ends the session at OpenAI and drops the tokens. confirmed is false
// when OpenAI could not be told. The registration is kept for the next sign-in
// unless remove is set.
func (m *Manager) SignOut(ctx context.Context, name string, remove func(ctx context.Context, name string) error) (confirmed bool, err error) {
	m.tokens.Lock()
	defer m.tokens.Unlock()
	r, err := m.load(ctx, name)
	if err != nil {
		return false, err
	}
	confirmed = true
	ctx = context.WithoutCancel(ctx)
	if r.RefreshToken != "" {
		confirmed = m.revoke(ctx, r) == nil || m.revoke(ctx, r) == nil
		r.clearTokens()
		if err := m.save(ctx, name, r); err != nil {
			return confirmed, err
		}
	}
	if remove != nil {
		return confirmed, remove(ctx, name)
	}
	return confirmed, nil
}

func (m *Manager) revoke(ctx context.Context, r *record) error {
	status, _, err := m.post(ctx, m.Endpoints.Revoke, url.Values{
		"token": {r.RefreshToken}, "token_type_hint": {"refresh_token"}, "client_id": {r.ClientID},
	})
	if err == nil && status != http.StatusOK {
		err = fmt.Errorf("chatgpt: revoke answered %d", status)
	}
	return err
}

type tokenAnswer struct {
	AccessToken  string `json:"access_token"`
	RefreshToken string `json:"refresh_token"`
	IDToken      string `json:"id_token"`
	ExpiresIn    int64  `json:"expires_in"`
	Scope        string `json:"scope"`
}

func (m *Manager) take(r *record, answer *tokenAnswer) {
	r.AccessToken = answer.AccessToken
	r.ExpiresAt = m.clock().Unix() + answer.ExpiresIn
	if answer.RefreshToken != "" {
		r.RefreshToken = answer.RefreshToken
	}
	if answer.IDToken != "" {
		r.IDToken = answer.IDToken
	}
	if answer.Scope != "" {
		r.Scopes = strings.Fields(answer.Scope)
	}
}

// refusedError is OpenAI's refusal of a token request. It names only the code:
// the answer itself could repeat what was sent.
type refusedError struct {
	status int
	code   string
}

func (e *refusedError) Error() string {
	return fmt.Sprintf("chatgpt: token request answered %d %s", e.status, e.code)
}

// ended reports a session that only a new sign-in brings back.
func (e *refusedError) ended() bool {
	switch e.code {
	case "invalid_grant", "invalid_refresh_token", "token_expired", "refresh_token_expired",
		"refresh_token_invalidated", "refresh_token_reused":
		return true
	}
	return false
}

func (m *Manager) askTokens(ctx context.Context, form url.Values) (*tokenAnswer, error) {
	status, body, err := m.post(ctx, m.Endpoints.Token, form)
	if err != nil {
		return nil, err
	}
	if status != http.StatusOK {
		return nil, &refusedError{status: status, code: errorCode(body)}
	}
	answer := &tokenAnswer{}
	if json.Unmarshal(body, answer) != nil || answer.AccessToken == "" || answer.ExpiresIn <= 0 {
		return nil, errors.New("chatgpt: token answer is incomplete")
	}
	return answer, nil
}

// errorCode reads the code of {"error":"code"} and {"error":{"code":"..."}}.
func errorCode(body []byte) string {
	var answer struct {
		Error json.RawMessage `json:"error"`
	}
	if json.Unmarshal(body, &answer) != nil {
		return ""
	}
	var code string
	if json.Unmarshal(answer.Error, &code) != nil {
		var object struct {
			Code string `json:"code"`
		}
		_ = json.Unmarshal(answer.Error, &object)
		code = object.Code
	}
	if len(code) > 64 || strings.ContainsFunc(code, func(r rune) bool { return r != '_' && (r < 'a' || r > 'z') && (r < '0' || r > '9') }) {
		return ""
	}
	return code
}

func (m *Manager) post(ctx context.Context, address string, form url.Values) (int, []byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, address, strings.NewReader(form.Encode()))
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	return m.send(req)
}

func (m *Manager) send(req *http.Request) (int, []byte, error) {
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "chronicles-decree")
	res, err := m.http.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer func() { _ = res.Body.Close() }()
	body, err := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	return res.StatusCode, body, err
}
