// Shared outbound HTTP scaffolding for provider adapters.
//
// One place builds the URL, config headers, auth, and status handling, so a
// new protocol, model probe, health check, or image backend does not copy
// the request/response plumbing.
package api

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net/http"
	"strings"
)

// OutboundRequest is one provider HTTP call. Path is appended to the
// resolved base URL; Body nil means no body (and no Content-Type).
type OutboundRequest struct {
	Method string
	Path   string
	Body   []byte
	Accept string
}

// DoRequest runs one provider request with the resolved base URL, config
// headers, and auth. The caller owns the response body and maps the status
// with StatusError (health probes inspect the status directly). Timeouts are
// the caller's context: streaming is deliberately open-ended.
func DoRequest(ctx context.Context, client *http.Client, rc ResolvedConnection, secret string, req OutboundRequest) (*http.Response, error) {
	if strings.TrimSpace(rc.Connection) == "" {
		return nil, fmt.Errorf("api: base URL is required")
	}
	method := strings.TrimSpace(req.Method)
	if method == "" {
		method = http.MethodPost
	}
	path := strings.TrimSpace(req.Path)
	if path == "" {
		path = "/"
	}
	if !strings.HasPrefix(path, "/") {
		path = "/" + path
	}
	var body io.Reader
	if req.Body != nil {
		body = bytes.NewReader(req.Body)
	}
	hreq, err := http.NewRequestWithContext(ctx, method,
		strings.TrimRight(rc.Connection, "/")+path, body)
	if err != nil {
		return nil, fmt.Errorf("api: build request: %w", err)
	}
	if req.Body != nil {
		hreq.Header.Set("Content-Type", "application/json")
	}
	if req.Accept != "" {
		hreq.Header.Set("Accept", req.Accept)
	}
	for k, v := range rc.Headers {
		hreq.Header.Set(k, v)
	}
	applyAuth(hreq, rc.AuthScheme, secret)
	if client == nil {
		client = http.DefaultClient
	}
	res, err := client.Do(hreq)
	if err != nil {
		return nil, fmt.Errorf("api: request: %w", err)
	}
	return res, nil
}

// DoJSON runs one request and reads a bounded body. Non-2xx responses become
// *HTTPError. The caller closes nothing.
func DoJSON(ctx context.Context, client *http.Client, rc ResolvedConnection, secret string, req OutboundRequest, limit int64) ([]byte, error) {
	res, err := DoRequest(ctx, client, rc, secret, req)
	if err != nil {
		return nil, err
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return nil, StatusError(res)
	}
	if limit <= 0 {
		limit = 1 << 20
	}
	body, err := io.ReadAll(io.LimitReader(res.Body, limit))
	if err != nil {
		return nil, fmt.Errorf("api: read response: %w", err)
	}
	return body, nil
}

// StatusError builds the typed error for a non-2xx response. It consumes a
// bounded body snippet and honors Retry-After in seconds or HTTP-date form.
func StatusError(res *http.Response) *HTTPError {
	snippet, _ := io.ReadAll(io.LimitReader(res.Body, 4096))
	return &HTTPError{
		StatusCode: res.StatusCode,
		Status:     res.Status,
		RetryAfter: retryAfterFrom(res),
		Body:       strings.TrimSpace(string(snippet)),
	}
}
