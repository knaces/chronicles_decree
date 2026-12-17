package httpapi

import (
	"io"
	"net/http"
	"strconv"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/images"
)

// RegisterImageRoutes registers the chat image list and byte delivery routes.
func RegisterImageRoutes(reg *Registry, deps Deps) {
	h := &handlers{deps: deps}

	Register[NoRequest, ChatImagesResponse](reg, http.MethodGet, "/chats/{id}/images",
		"List one ascending page of chat images (?before_position, ?limit)", AccessSession, h.listChatImages)
	RegisterStream[NoRequest, []byte](reg, http.MethodGet, "/chats/{id}/images/{imageID}/bytes",
		"Stream a chat image's bytes with private cache headers", AccessSession, h.chatImageBytes)
}

func imageManagerOf(c *Call) (*images.Manager, error) {
	if c.Space == nil || c.Space.Images == nil {
		return nil, apperr.NotConfigured("httpapi: images manager is not configured")
	}
	return c.Space.Images, nil
}

func (h *handlers) listChatImages(c *Call, _ NoRequest) (ChatImagesResponse, error) {
	chatID, err := chatIDParam(c)
	if err != nil {
		return ChatImagesResponse{}, err
	}
	beforePosition, err := chatQueryBeforePosition(c)
	if err != nil {
		return ChatImagesResponse{}, err
	}
	limit, err := chatQueryLimit(c)
	if err != nil {
		return ChatImagesResponse{}, err
	}
	if limit <= 0 {
		history, herr := c.Space.HistorySettings(c.Context, chatID)
		if herr != nil {
			return ChatImagesResponse{}, herr
		}
		limit = history.OlderImages
	}
	if limit < 1 {
		limit = 1
	}
	if limit > 200 {
		limit = 200
	}
	mgr, err := imageManagerOf(c)
	if err != nil {
		return ChatImagesResponse{}, err
	}
	page, err := mgr.ListPage(c.Context, chatID, limit, beforePosition)
	if err != nil {
		return ChatImagesResponse{}, err
	}
	return ChatImagesResponse{
		Images:             chatImagesFrom(page.Images),
		HasMore:            page.HasMore,
		NextBeforePosition: page.NextBeforePosition,
	}, nil
}

func (h *handlers) chatImageBytes(c *Call, _ NoRequest) error {
	w := c.ResponseWriter
	// Error responses must never be cached; the success path replaces this
	// with the private cache header.
	w.Header().Set("Cache-Control", "no-store")
	chatID, err := chatIDParam(c)
	if err != nil {
		return err
	}
	imageID, err := chatParam(c, "imageID", "image id")
	if err != nil {
		return err
	}
	mgr, err := imageManagerOf(c)
	if err != nil {
		return err
	}
	file, img, err := mgr.OpenBytes(c.Context, chatID, imageID)
	if err != nil {
		return err
	}
	defer func() { _ = file.Close() }()
	info, err := file.Stat()
	if err != nil {
		return err
	}
	w.Header().Set("Cache-Control", "private, max-age=3600")
	w.Header().Set("Content-Type", img.MIME)
	w.Header().Set("Content-Length", strconv.FormatInt(info.Size(), 10))
	w.WriteHeader(http.StatusOK)
	_, err = io.Copy(w, file)
	return err
}
