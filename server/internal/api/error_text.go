package api

import (
	"encoding/json"
	"net/url"
	"regexp"
	"strings"
	"unicode"
)

const (
	// providerTextRunes bounds the provider text shown to a user.
	providerTextRunes = 300
	// providerTextScanRunes bounds the raw text retained and scanned.
	providerTextScanRunes = 4096
	// providerTextMinSecret is the shortest configured value redacted by exact
	// match; shorter values ("1", "true") would blank ordinary words.
	providerTextMinSecret = 6

	redactedText = "[redacted]"
)

var (
	errTextURL = regexp.MustCompile(`(?i)\b[a-z][a-z0-9+.\-]*://[^\s"'<>]+`)
	// name: value / name=value for credential-bearing headers and parameters.
	errTextNamed = regexp.MustCompile(`(?i)\b(authorization|cookie|[a-z\-]*api[\-_ ]?key|[a-z]+[\-_ ]token|secret|password|token)\b(["']?\s*[:=]\s*["']?)(?:(?:bearer|basic)\s+)?[^\s"',;&}]+`)
	errTextAuth  = regexp.MustCompile(`(?i)\b(bearer|basic)\s+([A-Za-z0-9._~+/=*\-]{8,})`)
	errTextKey   = regexp.MustCompile(`\b(?:(?:sk|pk|rk|gsk|xai|hf|nvapi|pplx)[\-_][A-Za-z0-9_*.\-]{6,}|AIza[A-Za-z0-9_\-]{10,})`)
	errTextJWT   = regexp.MustCompile(`\beyJ[A-Za-z0-9_\-]{8,}(?:\.[A-Za-z0-9_\-]*)*`)
	errTextMask  = regexp.MustCompile(`[A-Za-z0-9_\-]*\*{3,}[A-Za-z0-9_\-]*`)
	errTextLong  = regexp.MustCompile(`[A-Za-z0-9]{24,}`)
)

var errSecretName = regexp.MustCompile(`(?i)(auth|cookie|api[\-_ ]?key|secret|password|credential|session|(^|[\-_])(token|key)$)`)

// LooksSecret reports whether a header or parameter is credential-shaped by
// name or value. Exports use it to leave such values out.
func LooksSecret(name, value string) bool {
	if errSecretName.MatchString(name) || errTextKey.MatchString(value) || errTextAuth.MatchString(value) {
		return true
	}
	long := errTextLong.FindString(value)
	return strings.ContainsAny(long, "0123456789")
}

// ProviderText returns the provider's own explanation of the failure, safe to
// show to a user: credentials are removed (the given configured values plus
// anything shaped like a key, token, or auth header), URLs lose user info,
// query, and fragment, control characters are dropped, and the length is
// bounded. It is the only way the text leaves this package; Error, logs, and
// Message never carry it. Empty when the provider gave no readable reason.
func (e *UpstreamError) ProviderText(secrets ...string) string {
	if e == nil || e.providerText == "" {
		return ""
	}
	text := e.providerText
	for _, secret := range secrets {
		if secret = strings.TrimSpace(secret); len(secret) >= providerTextMinSecret {
			text = strings.ReplaceAll(text, secret, redactedText)
		}
	}
	text = strings.Map(func(r rune) rune {
		switch {
		case r == '\n' || r == '\r' || r == '\t':
			return ' '
		case unicode.IsControl(r) || unicode.Is(unicode.Cf, r):
			return -1
		}
		return r
	}, text)
	text = errTextURL.ReplaceAllStringFunc(text, cleanErrorURL)
	text = RedactLongTokens(RedactCredentials(text))
	return sanitizeText(text, providerTextRunes)
}

// RedactCredentials removes everything written like a credential: named values,
// auth headers, provider keys, signed tokens and masked keys.
func RedactCredentials(text string) string {
	text = errTextNamed.ReplaceAllString(text, "${1}${2}"+redactedText)
	text = errTextAuth.ReplaceAllStringFunc(text, func(match string) string {
		scheme, value, _ := strings.Cut(match, " ")
		if len(value) < 20 && !strings.ContainsAny(value, "0123456789*") {
			return match // prose such as "Bearer authentication"
		}
		return scheme + " " + redactedText
	})
	text = errTextJWT.ReplaceAllString(text, redactedText)
	text = errTextKey.ReplaceAllString(text, redactedText)
	text = errTextMask.ReplaceAllString(text, redactedText)
	return text
}

// RedactLongTokens removes long runs of mixed letters and digits, which can be a
// key of an unknown shape. It also takes hashes and some file names.
func RedactLongTokens(text string) string {
	return errTextLong.ReplaceAllStringFunc(text, func(match string) string {
		if strings.ContainsAny(match, "0123456789") && strings.IndexFunc(match, unicode.IsLetter) >= 0 {
			return redactedText
		}
		return match
	})
}

// cleanErrorURL keeps scheme, host, and path; everything that can carry a
// credential is dropped.
func cleanErrorURL(raw string) string {
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" {
		return redactedText
	}
	return u.Scheme + "://" + u.Host + u.EscapedPath()
}

// providerErrorText extracts the human-readable reason from a provider error
// value or body: {"error": ...} envelopes, message/detail/description/msg
// fields, validation lists, and the nested provider error routers put in
// metadata.raw. Bodies that are not JSON yield nothing.
func providerErrorText(raw json.RawMessage) string {
	text := errorTextAt(raw, 0)
	if runes := []rune(text); len(runes) > providerTextScanRunes {
		text = string(runes[:providerTextScanRunes])
		// Drop the cut word: it could be a credential too short to recognize.
		text = text[:strings.LastIndexAny(text, " \t\r\n")+1]
	}
	return strings.TrimSpace(text)
}

func errorTextAt(raw json.RawMessage, depth int) string {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || depth > 8 {
		return ""
	}
	switch trimmed[0] {
	case '"':
		var text string
		if json.Unmarshal([]byte(trimmed), &text) != nil {
			return ""
		}
		text = strings.TrimSpace(text)
		// Routers forward the inner provider body as a string.
		if strings.HasPrefix(text, "{") && json.Valid([]byte(text)) {
			return errorTextAt(json.RawMessage(text), depth+1)
		}
		if strings.HasPrefix(text, "<") {
			return ""
		}
		return text
	case '[':
		var items []json.RawMessage
		if json.Unmarshal([]byte(trimmed), &items) != nil {
			return ""
		}
		for _, item := range items {
			if text := errorTextAt(item, depth+1); text != "" {
				return text
			}
		}
	case '{':
		var fields map[string]json.RawMessage
		if json.Unmarshal([]byte(trimmed), &fields) != nil {
			return ""
		}
		for _, key := range []string{"error", "message", "detail", "description", "msg"} {
			text := errorTextAt(fields[key], depth+1)
			if text == "" {
				continue
			}
			var metadata map[string]json.RawMessage
			if json.Unmarshal(fields["metadata"], &metadata) == nil {
				if inner := errorTextAt(metadata["raw"], depth+1); inner != "" && inner != text {
					text += ": " + inner
				}
			}
			return text
		}
	}
	return ""
}
