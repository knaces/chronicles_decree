package httpapi

import (
	"bytes"
	"encoding/json"
	"io"
	"mime"
	"net/http"
	"reflect"

	"chronicles-decree/server/internal/apperr"
)

// maxJSONBody bounds a JSON request below http.max_body_bytes, which leaves room
// for files.
const maxJSONBody = 64 << 20

// decodeBody is the single strict JSON body decoder in the edge.
//
// Rules:
//   - When Content-Type is present it must be application/json (else 415).
//   - The body is capped at min(http.max_body_bytes, 64 MiB) (else 413).
//   - Unknown fields are rejected and trailing data is rejected (both 400).
//   - optionalBody allows an absent/empty body for bodyless posts (zero value).
func decodeBody(c *Call, reqType reflect.Type, dest any, optionalBody bool) error {
	r := c.Request
	if ct := r.Header.Get("Content-Type"); ct != "" {
		mediaType, _, err := mime.ParseMediaType(ct)
		if err != nil || mediaType != "application/json" {
			return newStatusError(http.StatusUnsupportedMediaType, apperr.CodeValidation,
				"Content-Type must be application/json", nil)
		}
	}

	maxBytes, err := c.maxBodyBytes()
	if err != nil {
		return err
	}

	maxBytes = min(maxBytes, maxJSONBody)
	limited := io.LimitReader(r.Body, maxBytes+1)
	body, err := io.ReadAll(limited)
	if err != nil {
		return apperr.Validation("could not read request body", err.Error())
	}
	if int64(len(body)) > maxBytes {
		return newStatusError(http.StatusRequestEntityTooLarge, apperr.CodeValidation,
			"request body is too large", map[string]any{"limit": maxBytes})
	}

	trimmed := bytes.TrimSpace(body)
	if len(trimmed) == 0 {
		if optionalBody {
			return nil
		}
		return apperr.Validation("request body is required", "")
	}
	if reqType.Kind() == reflect.Struct && trimmed[0] != '{' {
		return apperr.Validation("invalid request body", "request body must be a JSON object")
	}

	dec := json.NewDecoder(bytes.NewReader(trimmed))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dest); err != nil {
		if err == io.EOF {
			return apperr.Validation("request body is required", "")
		}
		return apperr.Validation("invalid request body", err.Error())
	}
	var trailing any
	if err := dec.Decode(&trailing); err != io.EOF {
		return apperr.Validation("invalid request body", "unexpected trailing data")
	}
	return nil
}
