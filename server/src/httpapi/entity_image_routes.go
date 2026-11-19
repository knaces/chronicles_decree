package httpapi

import (
	"context"
	"errors"
	"io"
	"mime"
	"net/http"
	"strings"
	"time"

	"chronicles-decree/server/src/chat"
	"chronicles-decree/server/src/identity"
	"chronicles-decree/server/src/imageasset"
	"chronicles-decree/server/src/media"
)

// galleryUpload is one parsed image upload.
type galleryUpload struct {
	data []byte
	ext  string
	tags []string
	note string
}

// readGalleryUpload reads an image from either a multipart form (`file`
// part, plus optional `tags`/`note` fields) or a raw body with an image
// Content-Type (tags/note from the query). Anything that is not an
// image type is rejected.
func readGalleryUpload(w http.ResponseWriter, r *http.Request) (galleryUpload, bool) {
	r.Body = http.MaxBytesReader(w, r.Body, imageasset.MaxBytes)
	contentType := r.Header.Get("Content-Type")
	mediaType, _, _ := mime.ParseMediaType(contentType)

	var out galleryUpload
	if strings.HasPrefix(mediaType, "multipart/form-data") {
		reader, err := r.MultipartReader()
		if err != nil {
			writeJSON(w, http.StatusBadRequest, errorBody{Error: "invalid multipart body"})
			return galleryUpload{}, false
		}
		for {
			part, err := reader.NextPart()
			if errors.Is(err, io.EOF) {
				break
			}
			if err != nil {
				writeJSON(w, http.StatusBadRequest, errorBody{Error: "invalid multipart body"})
				return galleryUpload{}, false
			}
			value, err := io.ReadAll(part)
			if err != nil {
				writeJSON(w, http.StatusBadRequest, errorBody{Error: "upload too large or unreadable"})
				return galleryUpload{}, false
			}
			switch part.FormName() {
			case "file", "image":
				if out.data == nil {
					out.data = value
				}
			case "tags":
				out.tags = append(out.tags, splitTags(string(value))...)
			case "note":
				out.note = string(value)
			}
			_ = part.Close()
		}
	} else {
		data, err := io.ReadAll(r.Body)
		if err != nil {
			writeJSON(w, http.StatusRequestEntityTooLarge, errorBody{Error: "upload too large"})
			return galleryUpload{}, false
		}
		out.data = data
		out.tags = splitTags(r.URL.Query().Get("tags"))
		out.note = r.URL.Query().Get("note")
	}

	if len(out.data) == 0 {
		writeJSON(w, http.StatusBadRequest, errorBody{Error: "image upload is empty"})
		return galleryUpload{}, false
	}
	sniffed := http.DetectContentType(out.data)
	out.ext = media.ExtensionForMIME(sniffed)
	if !strings.HasPrefix(sniffed, "image/") || out.ext == "" {
		writeJSON(w, http.StatusBadRequest, errorBody{Error: "unsupported image type (png, jpeg, webp, gif)"})
		return galleryUpload{}, false
	}
	return out, true
}

func splitTags(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	parts := strings.FieldsFunc(raw, func(r rune) bool { return r == ',' || r == '\n' })
	out := make([]string, 0, len(parts))
	for _, part := range parts {
		if tag := strings.TrimSpace(part); tag != "" {
			out = append(out, tag)
		}
	}
	return out
}

type imageTagsRequest struct {
	Tags []string `json:"tags"`
	Note string   `json:"note"`
}

type imageFileRequest struct {
	File string `json:"file"`
}

// serveGalleryImage streams one gallery asset with containment already
// enforced by the owning manager.
func serveGalleryImage(w http.ResponseWriter, r *http.Request, path string, err error) {
	if err != nil {
		writeError(w, err)
		return
	}
	w.Header().Set("Cache-Control", "private, max-age=3600")
	http.ServeFile(w, r, path)
}

// pathFile validates the file path segment.
func pathFile(w http.ResponseWriter, r *http.Request) (string, bool) {
	file := r.PathValue("file")
	if !imageasset.ValidFile(file) {
		writeJSON(w, http.StatusBadRequest, errorBody{Error: "invalid image file name"})
		return "", false
	}
	return file, true
}

// --- Characters ---

func (h *handlers) uploadCharacterImage(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	upload, ok := readGalleryUpload(w, r)
	if !ok {
		return
	}
	saved, err := h.deps.Characters.AddImage(r.Context(), id, upload.data, upload.ext, upload.note, upload.tags)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, saved)
}

func (h *handlers) patchCharacterImage(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	file, ok := pathFile(w, r)
	if !ok {
		return
	}
	var req imageTagsRequest
	if !decodeBody(w, r, &req) {
		return
	}
	saved, err := h.deps.Characters.UpdateImage(r.Context(), id, file, req.Note, req.Tags)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, saved)
}

func (h *handlers) deleteCharacterImage(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	file, ok := pathFile(w, r)
	if !ok {
		return
	}
	saved, err := h.deps.Characters.DeleteImage(r.Context(), id, file)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, saved)
}

func (h *handlers) primaryCharacterImage(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	var req imageFileRequest
	if !decodeBody(w, r, &req) {
		return
	}
	saved, err := h.deps.Characters.SetPrimaryImage(r.Context(), id, strings.TrimSpace(req.File))
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, saved)
}

func (h *handlers) getCharacterImage(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	file, ok := pathFile(w, r)
	if !ok {
		return
	}
	path, err := h.deps.Characters.ImageFile(r.Context(), id, file)
	serveGalleryImage(w, r, path, err)
}

// generateEntityImageRequest is the "Imagine" request for one entity.
type generateEntityImageRequest struct {
	Prompt   string   `json:"prompt"`
	Negative string   `json:"negative"`
	Style    string   `json:"style"`
	Tags     []string `json:"tags"`
	Seed     int64    `json:"seed"`
}

// entityGenerationTimeout bounds one textgen + image round trip.
const entityGenerationTimeout = 180 * time.Second

// generatedAssetNote stores the prompt on the gallery asset (meta only).
func generatedAssetNote(prompt string) string {
	runes := []rune(strings.TrimSpace(prompt))
	if len(runes) > 500 {
		runes = runes[:500]
	}
	return string(runes)
}

// generatedAssetExt maps a provider MIME to a stored extension.
func generatedAssetExt(mimeType string) string {
	if ext := media.ExtensionForMIME(mimeType); ext != "" {
		return ext
	}
	return ".png"
}

func (h *handlers) generateCharacterImage(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	var req generateEntityImageRequest
	if !decodeBody(w, r, &req) {
		return
	}
	sheet, err := h.deps.Characters.Get(r.Context(), id)
	if err != nil {
		writeError(w, err)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), entityGenerationTimeout)
	defer cancel()
	universeName := ""
	if strings.HasPrefix(sheet.Source, "universe:") {
		universeName = identity.DisplayName(strings.TrimPrefix(sheet.Source, "universe:"))
	}
	result, err := h.deps.Chats.GenerateEntityImage(ctx, chat.EntityImageRequest{
		Kind: "character", Name: identity.DisplayName(sheet.Name), Universe: universeName,
		Note: sheet.Note, Description: sheet.Description.Content, Tags: sheet.Tags,
		Prompt: req.Prompt, Negative: req.Negative, Style: req.Style, Seed: req.Seed,
	})
	if err != nil {
		writeError(w, err)
		return
	}
	tags := append([]string{"generated"}, req.Tags...)
	saved, err := h.deps.Characters.AddImage(ctx, id, result.Bytes,
		generatedAssetExt(result.MIME), generatedAssetNote(result.Prompt), tags)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, saved)
}

func (h *handlers) generateUniverseImage(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	var req generateEntityImageRequest
	if !decodeBody(w, r, &req) {
		return
	}
	card, ok := h.deps.Universes.Get(name)
	if !ok {
		writeJSON(w, http.StatusNotFound, errorBody{Error: "universe not found"})
		return
	}
	// Reject template writes before spending a generation.
	if _, err := h.deps.Universes.ImageDir(name); err != nil {
		writeError(w, err)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), entityGenerationTimeout)
	defer cancel()
	result, err := h.deps.Chats.GenerateEntityImage(ctx, chat.EntityImageRequest{
		Kind: "universe", Name: identity.DisplayName(card.Name), Universe: identity.DisplayName(card.Name),
		Note: card.Note, Tags: card.Tags,
		Prompt: req.Prompt, Negative: req.Negative, Style: req.Style, Seed: req.Seed,
	})
	if err != nil {
		writeError(w, err)
		return
	}
	tags := append([]string{"generated"}, req.Tags...)
	saved, err := h.deps.Universes.AddImage(name, result.Bytes,
		generatedAssetExt(result.MIME), generatedAssetNote(result.Prompt), tags)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, saved)
}

// --- Universes ---

func (h *handlers) uploadUniverseImage(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	upload, ok := readGalleryUpload(w, r)
	if !ok {
		return
	}
	saved, err := h.deps.Universes.AddImage(name, upload.data, upload.ext, upload.note, upload.tags)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, saved)
}

func (h *handlers) patchUniverseImage(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	file, ok := pathFile(w, r)
	if !ok {
		return
	}
	var req imageTagsRequest
	if !decodeBody(w, r, &req) {
		return
	}
	saved, err := h.deps.Universes.UpdateImage(name, file, req.Note, req.Tags)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, saved)
}

func (h *handlers) deleteUniverseImage(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	file, ok := pathFile(w, r)
	if !ok {
		return
	}
	saved, err := h.deps.Universes.DeleteImage(name, file)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, saved)
}

func (h *handlers) primaryUniverseImage(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	var req imageFileRequest
	if !decodeBody(w, r, &req) {
		return
	}
	saved, err := h.deps.Universes.SetPrimaryImage(name, strings.TrimSpace(req.File))
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, saved)
}

func (h *handlers) getUniverseImage(w http.ResponseWriter, r *http.Request) {
	file, ok := pathFile(w, r)
	if !ok {
		return
	}
	path, err := h.deps.Universes.ImageFile(r.PathValue("name"), file)
	serveGalleryImage(w, r, path, err)
}
