package httpapi

import (
	"io"
	"mime"
	"net/http"
	"strings"

	"chronicles-decree/server/internal/apperr"
)

// rawBodyContentType parses the request Content-Type for raw-body routes. An
// absent header returns empty mediaType with no error; a malformed header maps
// to 415 validation. The media type is lowercased.
func rawBodyContentType(c *Call) (mediaType string, params map[string]string, err error) {
	ct := strings.TrimSpace(c.Request.Header.Get("Content-Type"))
	if ct == "" {
		return "", map[string]string{}, nil
	}
	mt, p, perr := mime.ParseMediaType(ct)
	if perr != nil {
		return "", nil, newStatusError(http.StatusUnsupportedMediaType, apperr.CodeValidation,
			"invalid Content-Type", nil)
	}
	if p == nil {
		p = map[string]string{}
	}
	return strings.ToLower(mt), p, nil
}

// readRawBody reads the request body up to min(http.max_body_bytes, maxBytes
// when > 0). Read failures return validation; an oversize body returns 413
// validation with the effective limit.
func readRawBody(c *Call, maxBytes int64) ([]byte, error) {
	maxBody, err := c.MaxBodyBytes()
	if err != nil {
		return nil, err
	}
	limit := maxBody
	if maxBytes > 0 && maxBytes < limit {
		limit = maxBytes
	}
	body, err := io.ReadAll(io.LimitReader(c.Request.Body, limit+1))
	if err != nil {
		return nil, apperr.Validation("could not read request body", err.Error())
	}
	if int64(len(body)) > limit {
		return nil, newStatusError(http.StatusRequestEntityTooLarge, apperr.CodeValidation,
			"request body is too large", map[string]any{"limit": limit})
	}
	return body, nil
}
