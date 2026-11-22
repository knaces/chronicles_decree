// Provider discovery and address diagnostics: the provider catalog, the
// outbound client, secret resolution, and the client-info candidates the
// connection editor shows for endpoint modes.
package httpapi

import (
	"context"
	"errors"
	"fmt"
	"net/http"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/storage"
)

// --- Provider discovery / diagnostics ---

// client returns the outbound transport (Mount always fills it).
func (h *handlers) client() *api.Client {
	if h.deps.Client != nil {
		return h.deps.Client
	}
	return api.NewClient()
}

// secretFor resolves a resolved connection's secret value. Missing
// secrets get a UI-readable message instead of the bare storage error.
func (h *handlers) secretFor(ctx context.Context, rc api.ResolvedConnection) (string, error) {
	if rc.SecretName == "" {
		return "", nil
	}
	if h.deps.Secrets == nil {
		return "", fmt.Errorf("secret %q is unavailable", rc.SecretName)
	}
	value, err := h.deps.Secrets.Get(ctx, rc.SecretName)
	if errors.Is(err, storage.ErrNotFound) {
		return "", fmt.Errorf("secret %q is not set", rc.SecretName)
	}
	if err != nil {
		return "", err
	}
	return value, nil
}

// listProviders returns the registered provider catalog.
func (h *handlers) listProviders(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"providers": api.Providers()})
}

// clientInfo reports the address candidates seen for this request and,
// optionally, the effective endpoint for one connection.
func (h *handlers) clientInfo(w http.ResponseWriter, r *http.Request) {
	info := api.ClientInfoFrom(r.Context())
	out := map[string]any{
		"remote_ip": info.RemoteIP,
		"proxy_ip":  info.ProxyIP,
		"hint_ip":   info.HintIP,
	}
	if raw := r.URL.Query().Get("api_id"); raw != "" {
		id, ok := parseQueryID(w, raw, "api_id")
		if !ok {
			return
		}
		a, err := h.deps.APIs.GetAPI(r.Context(), id)
		if err != nil {
			writeError(w, err)
			return
		}
		endpoint := api.EndpointConfig{}
		if a.Config != nil {
			endpoint = a.Config.Endpoint
		}
		out["api"] = map[string]any{
			"id":          a.ID,
			"name":        a.Name,
			"protocol":    a.Protocol,
			"mode":        endpoint.Mode,
			"source":      endpoint.Client.Source,
			"trust_proxy": endpoint.Client.TrustProxy,
			"use_webrtc":  endpoint.Client.UseWebRTC,
		}
		rc, err := h.deps.APIs.ResolveAPI(r.Context(), id)
		if err != nil {
			out["resolution_error"] = err.Error()
		} else {
			out["effective_ip"] = rc.ClientIP
			out["endpoint_source"] = rc.EndpointSource
			out["base_url"] = rc.Connection
		}
	}
	if raw := r.URL.Query().Get("connection_id"); raw != "" {
		id, ok := parseQueryID(w, raw, "connection_id")
		if !ok {
			return
		}
		conn, err := h.deps.APIs.GetConnection(r.Context(), id)
		if err != nil {
			writeError(w, err)
			return
		}
		parent, _ := h.deps.APIs.GetAPI(r.Context(), conn.APIID)
		endpoint := api.EndpointConfig{}
		if parent.Config != nil {
			endpoint = parent.Config.Endpoint
		}
		out["connection"] = map[string]any{
			"id":          conn.ID,
			"api_id":      conn.APIID,
			"name":        parent.Name,
			"protocol":    parent.Protocol,
			"mode":        endpoint.Mode,
			"source":      endpoint.Client.Source,
			"trust_proxy": endpoint.Client.TrustProxy,
			"use_webrtc":  endpoint.Client.UseWebRTC,
		}
		rc, err := h.deps.APIs.ResolveConnection(r.Context(), id)
		if err != nil {
			out["resolution_error"] = err.Error()
		} else {
			out["effective_ip"] = rc.ClientIP
			out["endpoint_source"] = rc.EndpointSource
			out["base_url"] = rc.Connection
		}
	}
	writeJSON(w, http.StatusOK, out)
}
