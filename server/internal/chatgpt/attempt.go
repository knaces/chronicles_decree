package chatgpt

import (
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"math/big"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/google/uuid"

	"chronicles-decree/server/internal/apperr"
)

const (
	callbackPath = "/auth/callback"
	// attemptLife is how long a started sign-in waits for the browser.
	attemptLife = 15 * time.Minute
	// anyPort is named in the return address when no listener could start. The
	// user then pastes the address, so nothing has to answer there.
	anyPort = "1455"
)

// States of an attempt.
const (
	StateWaiting = "waiting"
	StateDone    = "done"
	StateFailed  = "failed"
)

// Attempt is one started sign-in as the user sees it.
type Attempt struct {
	ID string
	// URL is OpenAI's sign-in page for this attempt.
	URL        string
	State      string
	Error      string
	SecretName string // when done
}

type attempt struct {
	Attempt
	secretName string // the sign-in to renew; "" makes a new one
	known      *record
	state      string
	nonce      string
	verifier   string
	redirect   string
	used       bool
	stop       func()
}

func (a *attempt) close() {
	if a.stop != nil {
		a.stop()
		a.stop = nil
	}
}

func randomText() string {
	raw := make([]byte, 32)
	_, _ = rand.Read(raw) // never fails
	return base64.RawURLEncoding.EncodeToString(raw)
}

// Start begins a sign-in and returns the page to open. name is an earlier
// sign-in to renew, "" for another account. An attempt still waiting ends.
//
// OpenAI sends the browser back to 127.0.0.1 and nowhere else. A listener there
// finishes the sign-in when the browser runs on this computer; from another
// device the user hands the address over themselves (Finish).
func (m *Manager) Start(ctx context.Context, name string) (Attempt, error) {
	a := &attempt{secretName: name, state: randomText(), nonce: randomText(), verifier: randomText()}
	a.ID, a.State = uuid.NewString(), StateWaiting
	if name != "" {
		known, err := m.load(ctx, name)
		if err != nil {
			return Attempt{}, err
		}
		a.known = known
	}
	host, err := m.hostID(ctx)
	if err != nil {
		return Attempt{}, err
	}

	port := anyPort
	listener, listenErr := net.Listen("tcp", "127.0.0.1:0")
	if listenErr == nil {
		_, port, _ = net.SplitHostPort(listener.Addr().String())
	}
	a.redirect = "http://127.0.0.1:" + port + callbackPath
	challenge := sha256.Sum256([]byte(a.verifier))
	query := url.Values{
		"client_id": {newClient}, "ext_agent_host_id": {host}, "response_type": {"code"},
		"redirect_uri": {a.redirect}, "scope": {scopes}, "resource": {m.Endpoints.API},
		"state": {a.state}, "nonce": {a.nonce}, "code_challenge_method": {"S256"},
		"code_challenge": {base64.RawURLEncoding.EncodeToString(challenge[:])},
	}
	if a.known != nil && a.known.ClientID != "" {
		query.Set("client_id", a.known.ClientID)
		if a.known.IDToken != "" {
			query.Set("id_token_hint", a.known.IDToken)
		}
		if a.known.Email != "" {
			query.Set("login_hint", a.known.Email)
		}
		if a.known.RefreshToken != "" && !a.known.planAllowed() {
			query.Set("prompt", "consent") // the plan was not allowed last time
		}
	} else {
		query.Set("agent_name_hint", appName)
	}
	a.URL = m.Endpoints.Authorize + "?" + query.Encode()

	var server *http.Server
	if listenErr == nil {
		server = &http.Server{Handler: m.callback(a.ID), ReadHeaderTimeout: callPatience}
		go func() { _ = server.Serve(listener) }()
	}
	expire := time.AfterFunc(attemptLife, func() {
		m.fail(a, "The sign-in took too long. Start again")
	})
	a.stop = func() {
		expire.Stop()
		if server != nil {
			// The page that says how it went is still being sent.
			go func() {
				ctx, cancel := context.WithTimeout(context.Background(), callPatience)
				defer cancel()
				_ = server.Shutdown(ctx)
			}()
		}
	}

	m.attempts.Lock()
	defer m.attempts.Unlock()
	if m.attempt != nil {
		m.attempt.close()
	}
	m.attempt = a
	return a.Attempt, nil
}

// Status reports the attempt.
func (m *Manager) Status(id string) (Attempt, error) {
	m.attempts.Lock()
	defer m.attempts.Unlock()
	if m.attempt == nil || m.attempt.ID != id {
		return Attempt{}, apperr.NotFound("This sign-in is no longer waiting. Start again")
	}
	return m.attempt.Attempt, nil
}

// Cancel drops a waiting attempt.
func (m *Manager) Cancel(id string) {
	m.attempts.Lock()
	defer m.attempts.Unlock()
	if m.attempt != nil && m.attempt.ID == id {
		m.attempt.close()
		m.attempt = nil
	}
}

func (m *Manager) fail(a *attempt, message string) {
	m.attempts.Lock()
	defer m.attempts.Unlock()
	if a.State == StateWaiting {
		a.State, a.Error = StateFailed, message
	}
	a.close()
}

// Finish completes an attempt with the address the browser was sent back to.
func (m *Manager) Finish(ctx context.Context, id, address string) (Attempt, error) {
	u, err := url.Parse(strings.TrimSpace(address))
	if err != nil || u.Path != callbackPath || u.Query().Get("state") == "" {
		return Attempt{}, apperr.Validation("This is not the address of the page ChatGPT sent you to. It starts with http://127.0.0.1", "address")
	}
	return m.finish(ctx, id, u.Query())
}

func (m *Manager) finish(ctx context.Context, id string, query url.Values) (Attempt, error) {
	m.attempts.Lock()
	a := m.attempt
	if a == nil || a.ID != id {
		m.attempts.Unlock()
		return Attempt{}, apperr.NotFound("This sign-in is no longer waiting. Start again")
	}
	if subtle.ConstantTimeCompare([]byte(query.Get("state")), []byte(a.state)) != 1 {
		m.attempts.Unlock()
		return Attempt{}, apperr.Validation("This address belongs to another sign-in. Use the page opened last", "address")
	}
	if a.used { // the browser may load the page twice
		out := a.Attempt
		m.attempts.Unlock()
		return out, nil
	}
	a.used = true
	m.attempts.Unlock()

	name, err := m.complete(context.WithoutCancel(ctx), a, query)
	if err != nil {
		message := "ChatGPT's sign-in did not work. Start again"
		var told toldError
		if errors.As(err, &told) {
			message = string(told)
		}
		m.fail(a, message)
	}
	m.attempts.Lock()
	defer m.attempts.Unlock()
	if err == nil {
		a.State, a.SecretName = StateDone, name
		a.close()
	}
	return a.Attempt, nil
}

// toldError is a failure in words for the user.
type toldError string

func (e toldError) Error() string { return string(e) }

func (m *Manager) complete(ctx context.Context, a *attempt, query url.Values) (string, error) {
	if iss := query.Get("iss"); iss != "" && iss != m.Endpoints.Issuer {
		return "", errors.New("chatgpt: another issuer answered")
	}
	if code := query.Get("error"); code == "access_denied" {
		return "", toldError("The sign-in was declined at ChatGPT")
	} else if code != "" || query.Get("code") == "" {
		return "", errors.New("chatgpt: no code")
	}
	r := &record{ClientID: query.Get("client_id")}
	if a.known != nil && a.known.ClientID != "" {
		if r.ClientID != "" && r.ClientID != a.known.ClientID {
			return "", toldError("ChatGPT answered for another account")
		}
		r.ClientID = a.known.ClientID
	}
	if r.ClientID == "" || r.ClientID == newClient {
		return "", errors.New("chatgpt: no client id")
	}
	answer, err := m.askTokens(ctx, url.Values{
		"grant_type": {"authorization_code"}, "client_id": {r.ClientID}, "code": {query.Get("code")},
		"code_verifier": {a.verifier}, "redirect_uri": {a.redirect}, "resource": {m.Endpoints.API},
	})
	if err != nil {
		return "", err
	}
	claims, err := m.checkIDToken(ctx, answer.IDToken, r.ClientID, a.nonce)
	if err != nil {
		return "", err
	}
	if a.known != nil && a.known.Subject != "" && a.known.Subject != claims.Subject {
		return "", toldError("This is another ChatGPT account than before. Use Add account for it")
	}
	if answer.RefreshToken == "" {
		return "", errors.New("chatgpt: no refresh token")
	}
	r.Email, r.Subject = claims.Email, claims.Subject
	m.take(r, answer)

	name := a.secretName
	if name == "" {
		name = secretPrefix + uuid.NewString()[:8]
	}
	m.tokens.Lock()
	defer m.tokens.Unlock()
	return name, m.save(ctx, name, r)
}

type idClaims struct {
	Issuer   string          `json:"iss"`
	Subject  string          `json:"sub"`
	Audience json.RawMessage `json:"aud"`
	Expires  int64           `json:"exp"`
	Nonce    string          `json:"nonce"`
	Email    string          `json:"email"`
}

func (c idClaims) isFor(client string) bool {
	var one string
	if json.Unmarshal(c.Audience, &one) == nil {
		return one == client
	}
	var many []string
	return json.Unmarshal(c.Audience, &many) == nil && len(many) == 1 && many[0] == client
}

// checkIDToken verifies who signed in: OpenAI's signature (RS256, the one kind
// it uses), and that the token is for this app and this attempt.
func (m *Manager) checkIDToken(ctx context.Context, token, client, nonce string) (idClaims, error) {
	var claims idClaims
	bad := errors.New("chatgpt: the ID token is not valid")
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return claims, bad
	}
	var header struct {
		Alg string `json:"alg"`
		Kid string `json:"kid"`
	}
	rawHeader, err1 := base64.RawURLEncoding.DecodeString(parts[0])
	rawClaims, err2 := base64.RawURLEncoding.DecodeString(parts[1])
	signature, err3 := base64.RawURLEncoding.DecodeString(parts[2])
	if errors.Join(err1, err2, err3) != nil || json.Unmarshal(rawHeader, &header) != nil ||
		json.Unmarshal(rawClaims, &claims) != nil || header.Alg != "RS256" {
		return claims, bad
	}
	key, err := m.signingKey(ctx, header.Kid)
	if err != nil {
		return claims, err
	}
	sum := sha256.Sum256([]byte(parts[0] + "." + parts[1]))
	if rsa.VerifyPKCS1v15(key, crypto.SHA256, sum[:], signature) != nil {
		return claims, bad
	}
	if claims.Issuer != m.Endpoints.Issuer || !claims.isFor(client) || claims.Subject == "" ||
		claims.Nonce != nonce || m.clock().Add(-time.Minute).Unix() > claims.Expires {
		return claims, bad
	}
	return claims, nil
}

func (m *Manager) signingKey(ctx context.Context, kid string) (*rsa.PublicKey, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, m.Endpoints.Keys, nil)
	if err != nil {
		return nil, err
	}
	status, body, err := m.send(req)
	if err != nil {
		return nil, err
	}
	var set struct {
		Keys []struct {
			Kty string `json:"kty"`
			Kid string `json:"kid"`
			N   string `json:"n"`
			E   string `json:"e"`
		} `json:"keys"`
	}
	if status != http.StatusOK || json.Unmarshal(body, &set) != nil {
		return nil, errors.New("chatgpt: the signing keys could not be read")
	}
	for _, key := range set.Keys {
		if key.Kty != "RSA" || key.Kid != kid {
			continue
		}
		n, err1 := base64.RawURLEncoding.DecodeString(key.N)
		e, err2 := base64.RawURLEncoding.DecodeString(key.E)
		if errors.Join(err1, err2) != nil || len(n) < 256 || len(e) == 0 || len(e) > 4 {
			break
		}
		return &rsa.PublicKey{N: new(big.Int).SetBytes(n), E: int(new(big.Int).SetBytes(e).Int64())}, nil
	}
	return nil, errors.New("chatgpt: the ID token names an unknown key")
}

// callback answers the browser OpenAI sent back to this computer.
func (m *Manager) callback(id string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.Path != callbackPath {
			http.NotFound(w, r)
			return
		}
		text := "You are signed in to ChatGPT. Close this page and go back to " + appName + "."
		done, err := m.finish(r.Context(), id, r.URL.Query())
		if err != nil || done.State == StateFailed {
			text = "The sign-in did not work. Go back to " + appName + " to see why."
		}
		header := w.Header()
		header.Set("Content-Type", "text/plain; charset=utf-8")
		header.Set("Cache-Control", "no-store")
		header.Set("Referrer-Policy", "no-referrer")
		header.Set("X-Content-Type-Options", "nosniff")
		_, _ = w.Write([]byte(text))
	})
}
