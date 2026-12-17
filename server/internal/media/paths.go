// Package media owns the per-profile media store and the entity gallery
// (entity_media) manager. The store holds relative paths under one profile
// media root with a containment guard; the manager is the sole writer of
// entity_media and the catalog asset port for entity archives.
package media

import (
	"net/http"
	"path"
	"strings"

	"chronicles-decree/server/internal/apperr"
)

// Closed image MIME set supported by the media store.
const (
	MIMEPNG  = "image/png"
	MIMEJPEG = "image/jpeg"
	MIMEWEBP = "image/webp"
	MIMEGIF  = "image/gif"
)

var imageMIMEExt = map[string]string{
	MIMEPNG:  "png",
	MIMEJPEG: "jpg",
	MIMEWEBP: "webp",
	MIMEGIF:  "gif",
}

// MIMEExt maps a supported image MIME type to its canonical extension
// (png|jpg|webp|gif). It reports false for any other MIME type.
func MIMEExt(mime string) (string, bool) {
	ext, ok := imageMIMEExt[strings.ToLower(strings.TrimSpace(mime))]
	return ext, ok
}

// DetectImageMIME sniffs image bytes and returns the canonical MIME type when
// it is in the closed supported set. Unsupported or empty input reports false.
func DetectImageMIME(data []byte) (string, bool) {
	if len(data) == 0 {
		return "", false
	}
	mime := strings.ToLower(strings.TrimSpace(http.DetectContentType(data)))
	if _, ok := imageMIMEExt[mime]; !ok {
		return "", false
	}
	return mime, true
}

// validateImageExt accepts only the canonical extensions emitted by MIMEExt.
func validateImageExt(ext string) error {
	switch ext {
	case "png", "jpg", "webp", "gif":
		return nil
	default:
		return apperr.Validation("unsupported image extension", "ext must be png|jpg|webp|gif")
	}
}

// validateSegment accepts only a single safe path segment: no separators,
// NUL, drive colon, whitespace padding, leading/trailing dot, or non-opaque
// characters. Ids and entity kinds are opaque tokens, never user paths.
func validateSegment(field, value string) error {
	if value == "" || value == "." || value == ".." {
		return apperr.Validation("invalid "+field, "must be a single safe path segment")
	}
	if len(value) > 255 {
		return apperr.Validation("invalid "+field, "segment is too long")
	}
	if strings.ContainsAny(value, "/\\") || strings.ContainsRune(value, 0) {
		return apperr.Validation("invalid "+field, value)
	}
	if strings.HasPrefix(value, ".") || strings.HasSuffix(value, ".") {
		return apperr.Validation("invalid "+field, value)
	}
	if strings.TrimSpace(value) != value {
		return apperr.Validation("invalid "+field, value)
	}
	for _, r := range value {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9', r == '-', r == '_', r == '.':
		default:
			return apperr.Validation("invalid "+field, value)
		}
	}
	return nil
}

// ChatImageRelPath builds the store-relative path for one chat image:
// images/<chatID>/<imageID><ext>.
func ChatImageRelPath(chatID, imageID, ext string) (string, error) {
	if err := validateSegment("chat id", chatID); err != nil {
		return "", err
	}
	if err := validateSegment("image id", imageID); err != nil {
		return "", err
	}
	if err := validateImageExt(ext); err != nil {
		return "", err
	}
	return "images/" + chatID + "/" + imageID + "." + ext, nil
}

// GalleryAssetRelPath builds the store-relative path for one entity gallery
// asset: gallery/<kind>/<entityID>/<assetID><ext>.
func GalleryAssetRelPath(kind, entityID, assetID, ext string) (string, error) {
	if err := validateSegment("entity kind", kind); err != nil {
		return "", err
	}
	if err := validateSegment("entity id", entityID); err != nil {
		return "", err
	}
	if err := validateSegment("asset id", assetID); err != nil {
		return "", err
	}
	if err := validateImageExt(ext); err != nil {
		return "", err
	}
	return "gallery/" + kind + "/" + entityID + "/" + assetID + "." + ext, nil
}

// validateRelPath enforces the store-relative path contract: slash-separated,
// already clean, relative, and composed of safe single segments.
func validateRelPath(rel string) error {
	if rel == "" {
		return apperr.Validation("invalid media path", "path is empty")
	}
	if strings.ContainsRune(rel, 0) {
		return apperr.Validation("invalid media path", "path contains NUL")
	}
	if strings.Contains(rel, "\\") {
		return apperr.Validation("invalid media path", "backslash is not allowed")
	}
	if strings.HasPrefix(rel, "/") || path.IsAbs(rel) {
		return apperr.Validation("invalid media path", "absolute paths are not allowed")
	}
	if len(rel) >= 2 && rel[1] == ':' {
		return apperr.Validation("invalid media path", "drive paths are not allowed")
	}
	if path.Clean(rel) != rel {
		return apperr.Validation("invalid media path", "path must be clean")
	}
	if rel == "." || rel == ".." {
		return apperr.Validation("invalid media path", rel)
	}
	for _, seg := range strings.Split(rel, "/") {
		if err := validateSegment("media path segment", seg); err != nil {
			return err
		}
	}
	return nil
}
