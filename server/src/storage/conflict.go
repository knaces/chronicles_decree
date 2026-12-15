package storage

import (
	"errors"
	"fmt"
	"strconv"
	"strings"
)

// ErrConflict marks a conditional write rejected because the stored token no
// longer matches the caller's expected token. The domain layer maps it onto a
// typed conflict carrying the freshly read row; the HTTP layer renders the one
// 409 shape from that.
var ErrConflict = errors.New("storage: editor token conflict")

// CompareToken reports whether a text token still matches an expected one.
// An empty expected token is an unconditional write; any other value must
// equal the stored token. Rows written before the token column landed read an
// empty stored token, so their first conditional write conflicts.
func CompareToken(stored, expected string) error {
	if expected == "" || stored == expected {
		return nil
	}
	return ErrConflict
}

// ParseRevision converts a client's opaque integer revision token (the value
// carried back from an `updated_at` column) into that integer. Empty means the
// caller has no token, so the write stays unconditional. Character and
// promptbook rows keep their integer `updated_at` as the revision because
// neither table has (or may gain) an RFC3339 token column.
func ParseRevision(raw string) (int64, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return 0, nil
	}
	revision, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || revision < 0 {
		return 0, fmt.Errorf("storage: revision %q is not a valid token", raw)
	}
	return revision, nil
}

// compareRevision is the integer form of CompareToken: 0 means "no token".
func compareRevision(stored, expected int64) error {
	if expected == 0 || stored == expected {
		return nil
	}
	return ErrConflict
}
