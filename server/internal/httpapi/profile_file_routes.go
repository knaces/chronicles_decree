package httpapi

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/auth"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/profilefile"
)

// maxProfileFileBytes bounds an uploaded profile file. It is written to disk as
// it comes in, so http.max_body_bytes, which bounds what is held in memory, does
// not apply.
const maxProfileFileBytes = 8 << 30

// ProfileExportRequest chooses the parts of a profile file. Password is that of
// the account, needed for the API keys.
type ProfileExportRequest struct {
	Parts    []string `json:"parts"`
	Password string   `json:"password,omitempty"`
}

// RegisterProfileFileRoutes registers the export and import of a whole profile.
func RegisterProfileFileRoutes(reg *Registry, deps Deps) {
	h := &handlers{deps: deps}
	RegisterStream[ProfileExportRequest, NoRequest](reg, http.MethodPost, "/profile/export",
		"Download chosen parts of the profile (settings|connections|keys|library|chats|pictures) as one .zip; keys need the account password", AccessSession, h.exportProfile)
	Register[NoRequest, profilefile.ProfileFilePreview](reg, http.MethodPost, "/profile/import/preview",
		"Read what a profile file in the raw body holds", AccessSession, h.previewProfileImport)
	Register[NoRequest, profilefile.ProfileImportResult](reg, http.MethodPost, "/profile/import",
		"Import chosen parts of a profile file in the raw body (?parts=settings,chats&mode=skip|overwrite|copy)", AccessSession, h.importProfile)
}

func (h *handlers) exportProfile(c *Call, req ProfileExportRequest) error {
	parts, err := profilefile.ParseParts(req.Parts)
	if err != nil {
		return err
	}
	if parts.Has(profilefile.PartKeys) {
		err := h.deps.Auth.StepUp(c.Context, c.Auth, req.Password, c.Client)
		if apperr.Is(err, apperr.CodeUnauthorized) {
			// The session is fine, so this must not read as a lost one.
			return apperr.Validation("The password is not right.", "password")
		}
		if err != nil {
			return err
		}
	}
	files := c.Space.ProfileFile
	f, err := files.CreateTemp()
	if err != nil {
		return err
	}
	defer discard(f)
	leftOut, err := files.Export(c.Context, f, parts, h.deps.Version)
	if err != nil {
		return err
	}
	size, err := f.Seek(0, io.SeekEnd)
	if err == nil {
		_, err = f.Seek(0, io.SeekStart)
	}
	if err != nil {
		return apperr.Internal(err)
	}
	if parts.Has(profilefile.PartKeys) {
		h.deps.Auth.RecordAudit(c.Context, c.Auth.Account.ID, auth.AuditEventKeysExported, nil)
	}
	w := c.ResponseWriter
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Length", strconv.FormatInt(size, 10))
	w.Header().Set("Cache-Control", "no-store")
	setAttachment(c, files.FileName())
	if len(leftOut) > 0 {
		w.Header().Set(leftOutHeader, leftOutValue(leftOut))
	}
	w.WriteHeader(http.StatusOK)
	_, err = io.Copy(w, f)
	return err
}

// leftOutHeader names, beside the file, the chats that are not in it: percent-encoded
// JSON {count, chats: [{name, reason}]}.
const leftOutHeader = "X-Left-Out"

func leftOutValue(all []profilefile.LeftOut) string {
	// A header has little room: the first ones by name, the rest as a number.
	const maxChats, maxName = 10, 40
	named := make([]profilefile.LeftOut, 0, maxChats)
	for _, one := range all[:min(len(all), maxChats)] {
		if name := []rune(one.Name); len(name) > maxName {
			one.Name = string(name[:maxName]) + "..."
		}
		named = append(named, one)
	}
	raw, _ := json.Marshal(map[string]any{"count": len(all), "chats": named})
	return url.PathEscape(string(raw))
}

func discard(f *os.File) {
	_ = f.Close()
	_ = os.Remove(f.Name())
}

// withProfileUpload runs fn on the uploaded file and removes it.
func withProfileUpload[T any](c *Call, fn func(path string) (T, error)) (T, error) {
	var none T
	f, err := c.Space.ProfileFile.CreateTemp()
	if err != nil {
		return none, err
	}
	defer discard(f)
	n, err := io.Copy(f, io.LimitReader(c.Request.Body, maxProfileFileBytes+1))
	if err != nil {
		var disk *os.PathError
		if errors.As(err, &disk) {
			return none, apperr.Internal(err)
		}
		return none, apperr.Validation("could not read request body", err.Error())
	}
	if n > maxProfileFileBytes {
		return none, newStatusError(http.StatusRequestEntityTooLarge, apperr.CodeValidation,
			"request body is too large", map[string]any{"limit": int64(maxProfileFileBytes)})
	}
	if err := f.Close(); err != nil {
		return none, apperr.Internal(err)
	}
	return fn(f.Name())
}

func (h *handlers) previewProfileImport(c *Call, _ NoRequest) (profilefile.ProfileFilePreview, error) {
	return withProfileUpload(c, c.Space.ProfileFile.Preview)
}

func (h *handlers) importProfile(c *Call, _ NoRequest) (profilefile.ProfileImportResult, error) {
	query := c.Request.URL.Query()
	parts, err := profilefile.ParseParts(strings.Split(query.Get("parts"), ","))
	if err != nil {
		return profilefile.ProfileImportResult{}, err
	}
	mode, err := library.ParseMode(query.Get("mode"))
	if err != nil {
		return profilefile.ProfileImportResult{}, err
	}
	return withProfileUpload(c, func(path string) (profilefile.ProfileImportResult, error) {
		return c.Space.ProfileFile.Import(c.Context, path, parts, mode)
	})
}
