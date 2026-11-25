package api

import (
	"context"
	"fmt"
	"net"
	"strings"

	"chronicles-decree/server/src/apperr"
)

// ClientInfo carries the address candidates observed for one browser
// request. The endpoint resolver decides which candidate to trust.
type ClientInfo struct {
	RemoteIP string
	ProxyIP  string
	HintIP   string
}

type clientInfoKey struct{}

// WithClientInfo attaches request address candidates to a context.
func WithClientInfo(ctx context.Context, info ClientInfo) context.Context {
	return context.WithValue(ctx, clientInfoKey{}, info)
}

// ClientInfoFrom returns the attached address candidates.
func ClientInfoFrom(ctx context.Context) ClientInfo {
	if info, ok := ctx.Value(clientInfoKey{}).(ClientInfo); ok {
		return info
	}
	return ClientInfo{}
}

// NormalizeIPLiteral accepts a bare IPv4/IPv6 literal and returns its
// canonical form. Empty input is valid and returns "".
func NormalizeIPLiteral(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	raw = strings.Trim(raw, "[]")
	if raw == "" {
		return "", nil
	}
	// Accept a zone on IPv6 link-local addresses but drop it for dialing.
	if i := strings.IndexByte(raw, '%'); i >= 0 {
		raw = raw[:i]
	}
	ip := net.ParseIP(raw)
	if ip == nil {
		return "", fmt.Errorf("%w: %q is not a valid IP address", apperr.ErrValidation, raw)
	}
	return ip.String(), nil
}

// IsLocalAddress reports whether the address is loopback, private, or
// link-local; these are the only browser hints accepted by default.
func IsLocalAddress(raw string) bool {
	ip := net.ParseIP(raw)
	if ip == nil {
		return false
	}
	return ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast()
}

// IsLocalHost reports whether a hostname names the local machine or a local
// network: empty, localhost, a .local name, or a loopback/private/link-local
// IP. Callers with full URLs pass the parsed hostname.
func IsLocalHost(host string) bool {
	host = strings.TrimSpace(host)
	host = strings.Trim(host, "[]")
	if host == "" || strings.EqualFold(host, "localhost") {
		return true
	}
	if net.ParseIP(host) != nil {
		return IsLocalAddress(host)
	}
	return strings.HasSuffix(strings.ToLower(host), ".local")
}

// ResolveClientAddress picks the effective address for a client-mode
// connection.
//
// source:
//
//	auto   trusted proxy, then remote socket, then browser hint
//	proxy  trusted proxy only
//	remote remote socket only
//	hint   browser hint, then trusted proxy, then remote socket
func ResolveClientAddress(info ClientInfo, source string, trustProxy bool) (string, string, error) {
	source = strings.ToLower(strings.TrimSpace(source))
	if source == "" {
		source = "auto"
	}
	remote, err := NormalizeIPLiteral(info.RemoteIP)
	if err != nil {
		return "", "", err
	}
	proxy, err := NormalizeIPLiteral(info.ProxyIP)
	if err != nil {
		return "", "", err
	}
	hint, err := NormalizeIPLiteral(info.HintIP)
	if err != nil {
		return "", "", err
	}
	if hint != "" && !IsLocalAddress(hint) {
		hint = "" // untrusted public hint
	}
	pickProxy := func() (string, bool) {
		if !trustProxy || proxy == "" {
			return "", false
		}
		return proxy, true
	}
	switch source {
	case "auto":
		if ip, ok := pickProxy(); ok {
			return ip, "proxy", nil
		}
		if remote != "" {
			return remote, "remote", nil
		}
		if hint != "" {
			return hint, "hint", nil
		}
	case "proxy":
		if !trustProxy {
			return "", "", fmt.Errorf("%w: proxy trust is disabled for this connection", apperr.ErrValidation)
		}
		if proxy == "" {
			return "", "", fmt.Errorf("%w: no proxy client address is available", apperr.ErrValidation)
		}
		return proxy, "proxy", nil
	case "remote":
		if remote != "" {
			return remote, "remote", nil
		}
	case "hint":
		if hint != "" {
			return hint, "hint", nil
		}
		if ip, ok := pickProxy(); ok {
			return ip, "proxy", nil
		}
		if remote != "" {
			return remote, "remote", nil
		}
	default:
		return "", "", fmt.Errorf("%w: invalid client address source %q", apperr.ErrValidation, source)
	}
	return "", "", fmt.Errorf("%w: no usable client address", apperr.ErrValidation)
}
