package httpapi

import (
	"crypto/sha256"
	"encoding/hex"
	"net/http"
)

// keptCopyIsCurrent lets the browser keep a file of the profile but ask before
// each use, so a kept picture shows nothing once the session is over. identity
// names the exact bytes. It answers 304 and returns true when the browser's
// copy is still the right one.
func (c *Call) keptCopyIsCurrent(identity string) bool {
	tag := sha256.Sum256([]byte(identity))
	etag := `"` + hex.EncodeToString(tag[:8]) + `"`
	header := c.ResponseWriter.Header()
	header.Set("Cache-Control", "private, no-cache")
	header.Set("ETag", etag)
	if c.Request.Header.Get("If-None-Match") != etag {
		return false
	}
	c.ResponseWriter.WriteHeader(http.StatusNotModified)
	return true
}
