package httpapi

import (
	"bytes"
	"net/http"
	"time"

	"chronicles-decree/server/internal/apperr"
)

// RegisterSpeechRoutes registers audio delivery and deletion. Audio is made by the actions
// "speech" and "speech.preview", whose jobs announce it.
func RegisterSpeechRoutes(reg *Registry, deps Deps) {
	h := &handlers{deps: deps}
	RegisterStream[NoRequest, []byte](reg, http.MethodGet, "/chats/{id}/audio/{audioID}/bytes",
		"Stream one spoken part; supports Range", AccessSession, h.chatAudioBytes)
	Register[NoRequest, AudioDeleteResponse](reg, http.MethodDelete, "/chats/{id}/audio",
		"Delete the spoken audio of a chat; reading a message again makes it anew", AccessSession, h.deleteChatAudio)
	Register[NoRequest, AudioDeleteResponse](reg, http.MethodDelete, "/account/media/audio",
		"Delete the spoken audio of all chats of the current profile", AccessSession, h.deleteAllAudio)
	RegisterStream[NoRequest, []byte](reg, http.MethodGet, "/speech/previews/{audioID}/bytes",
		"Stream one recent voice preview; supports Range", AccessSession, h.speechPreviewBytes)
}

// AudioDeleteResponse says how much space deleted audio took.
type AudioDeleteResponse struct {
	Bytes int64 `json:"bytes"`
}

func (h *handlers) deleteChatAudio(c *Call, _ NoRequest) (AudioDeleteResponse, error) {
	chatID, err := chatIDParam(c)
	if err != nil {
		return AudioDeleteResponse{}, err
	}
	return deleteAudio(c, chatID)
}

func (h *handlers) deleteAllAudio(c *Call, _ NoRequest) (AudioDeleteResponse, error) {
	return deleteAudio(c, "")
}

func deleteAudio(c *Call, chatID string) (AudioDeleteResponse, error) {
	if c.Space == nil || c.Space.Speech == nil {
		return AudioDeleteResponse{}, apperr.NotConfigured("httpapi: speech manager is not configured")
	}
	freed, err := c.Space.Speech.DeleteAudio(c.Context, chatID)
	return AudioDeleteResponse{Bytes: freed}, err
}

func (h *handlers) chatAudioBytes(c *Call, _ NoRequest) error {
	w := c.ResponseWriter
	w.Header().Set("Cache-Control", "no-store")
	chatID, err := chatIDParam(c)
	if err != nil {
		return err
	}
	audioID, err := chatParam(c, "audioID", "audio id")
	if err != nil {
		return err
	}
	if c.Space == nil || c.Space.Speech == nil {
		return apperr.NotConfigured("httpapi: speech manager is not configured")
	}
	file, mime, err := c.Space.Speech.OpenBytes(c.Context, chatID, audioID)
	if err != nil {
		return err
	}
	defer func() { _ = file.Close() }()
	// The bytes behind an id never change. Browsers seek with Range requests.
	if c.keptCopyIsCurrent(audioID) {
		return nil
	}
	w.Header().Set("Content-Type", mime)
	http.ServeContent(w, c.Request, "", time.Time{}, file)
	return nil
}

func (h *handlers) speechPreviewBytes(c *Call, _ NoRequest) error {
	w := c.ResponseWriter
	w.Header().Set("Cache-Control", "no-store")
	if c.Space == nil || c.Space.Speech == nil {
		return apperr.NotConfigured("httpapi: speech manager is not configured")
	}
	data, mime, err := c.Space.Speech.PreviewBytes(c.Params["audioID"])
	if err != nil {
		return err
	}
	w.Header().Set("Content-Type", mime)
	http.ServeContent(w, c.Request, "", time.Time{}, bytes.NewReader(data))
	return nil
}
