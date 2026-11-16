package httpapi

import (
	"crypto/rand"
	"encoding/hex"
	"log/slog"
	"net"
	"net/http"
	"runtime/debug"
	"strings"
	"time"

	"chronicles-decree/server/src/api"
)

// Wrap adds panic recovery, request IDs, and request logging.
func Wrap(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		requestID := requestID()
		r = r.WithContext(api.WithClientInfo(r.Context(), requestClientInfo(r)))
		w.Header().Set("X-Request-ID", requestID)
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("X-Frame-Options", "DENY")
		rec := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
		defer func() {
			if value := recover(); value != nil {
				slog.Error("http panic",
					"request_id", requestID,
					"method", r.Method,
					"path", r.URL.Path,
					"panic", value,
					"stack", string(debug.Stack()),
				)
				if !rec.wrote {
					writeJSON(rec, http.StatusInternalServerError, errorBody{Error: "internal error"})
				}
			}
			slog.Info("http",
				"request_id", requestID,
				"method", r.Method,
				"path", r.URL.Path,
				"status", rec.status,
				"duration_ms", time.Since(start).Milliseconds(),
			)
		}()
		next.ServeHTTP(rec, r)
	})
}

type statusRecorder struct {
	http.ResponseWriter
	status int
	wrote  bool
}

func (s *statusRecorder) WriteHeader(code int) {
	if s.wrote {
		return
	}
	s.status = code
	s.wrote = true
	s.ResponseWriter.WriteHeader(code)
}

func (s *statusRecorder) Write(p []byte) (int, error) {
	s.wrote = true
	return s.ResponseWriter.Write(p)
}

// Flush keeps SSE streaming working through the wrapper.
func (s *statusRecorder) Flush() {
	if f, ok := s.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

// Unwrap lets http.ResponseController reach the underlying writer.
func (s *statusRecorder) Unwrap() http.ResponseWriter {
	return s.ResponseWriter
}

func requestID() string {
	var buf [8]byte
	if _, err := rand.Read(buf[:]); err != nil {
		return hex.EncodeToString([]byte(time.Now().Format("150405.000000")))
	}
	return hex.EncodeToString(buf[:])
}

// requestClientInfo collects address candidates without deciding which
// one to trust; connection endpoint policy makes that decision.
func requestClientInfo(r *http.Request) api.ClientInfo {
	info := api.ClientInfo{}
	if raw := hostOnly(r.RemoteAddr); raw != "" {
		if ip, err := api.NormalizeIPLiteral(raw); err == nil {
			info.RemoteIP = ip
		}
	}
	if raw := firstForwardedIP(r.Header.Get("X-Forwarded-For")); raw != "" {
		if ip, err := api.NormalizeIPLiteral(raw); err == nil {
			info.ProxyIP = ip
		}
	}
	if info.ProxyIP == "" {
		if raw := strings.TrimSpace(r.Header.Get("X-Real-IP")); raw != "" {
			if ip, err := api.NormalizeIPLiteral(raw); err == nil {
				info.ProxyIP = ip
			}
		}
	}
	if raw := strings.TrimSpace(r.Header.Get("X-Chronicles-Client-IP")); raw != "" {
		if ip, err := api.NormalizeIPLiteral(raw); err == nil {
			info.HintIP = ip
		}
	}
	return info
}

func firstForwardedIP(raw string) string {
	for _, part := range strings.Split(raw, ",") {
		part = strings.TrimSpace(part)
		if part != "" {
			return part
		}
	}
	return ""
}

func hostOnly(addr string) string {
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		return strings.Trim(addr, "[]")
	}
	return host
}
