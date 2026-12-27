package httpapi

import (
	"crypto/sha256"
	"encoding/hex"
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
	Register[ChatImageUpdateRequest, ChatImageResponse](reg, http.MethodPut, "/chats/{id}/images/{imageID}",
		"Update a chat image row's editable metadata with revision CAS", AccessSession, h.updateChatImage)
	Register[LibraryDeleteRequest, Empty](reg, http.MethodDelete, "/chats/{id}/images/{imageID}",
		"Delete one chat image row (root-with-variants requires group delete) with revision CAS", AccessSession, h.deleteChatImage)
	Register[ChatImageMoveRequest, ChatImageResponse](reg, http.MethodPost, "/chats/{id}/images/{imageID}/move",
		"Move a chat image row before or after a row/image neighbor with revision CAS", AccessSession, h.moveChatImage)
	Register[ChatImageAnchorRequest, ChatImageResponse](reg, http.MethodPut, "/chats/{id}/images/{imageID}/anchor",
		"Set or detach a chat image row's anchor boundary turn with revision CAS", AccessSession, h.anchorChatImage)
	Register[LibraryDeleteRequest, ChatImageGroupDeleteResponse](reg, http.MethodPost, "/chats/{id}/images/{imageID}/group-delete",
		"Delete a chat image variant group with target revision CAS", AccessSession, h.deleteChatImageGroup)
	Register[ChatImageGalleryRequest, EntityMediaAssetResponse](reg, http.MethodPost, "/chats/{id}/images/{imageID}/gallery",
		"Copy a chat image into the gallery of a character or universe", AccessSession, h.saveChatImage)
	RegisterStream[NoRequest, []byte](reg, http.MethodGet, "/chats/{id}/images/{imageID}/bytes",
		"Stream a chat image's bytes; cached copies revalidate by ETag", AccessSession, h.chatImageBytes)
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

func chatImageTarget(c *Call) (chatID, imageID string, mgr *images.Manager, err error) {
	chatID, err = chatIDParam(c)
	if err != nil {
		return "", "", nil, err
	}
	imageID, err = chatParam(c, "imageID", "image id")
	if err != nil {
		return "", "", nil, err
	}
	mgr, err = imageManagerOf(c)
	if err != nil {
		return "", "", nil, err
	}
	return chatID, imageID, mgr, nil
}

func (h *handlers) updateChatImage(c *Call, req ChatImageUpdateRequest) (ChatImageResponse, error) {
	chatID, imageID, mgr, err := chatImageTarget(c)
	if err != nil {
		return ChatImageResponse{}, err
	}
	updated, err := mgr.Update(c.Context, chatID, imageID, req.ExpectedRevision, images.ImageUpdate{
		ShortID:  req.ShortID,
		Tags:     req.Tags,
		Prompt:   req.Prompt,
		Negative: req.Negative,
		Focus:    req.Focus,
	})
	if err != nil {
		return ChatImageResponse{}, err
	}
	return chatImageFrom(updated), nil
}

func (h *handlers) deleteChatImage(c *Call, req LibraryDeleteRequest) (Empty, error) {
	chatID, imageID, mgr, err := chatImageTarget(c)
	if err != nil {
		return Empty{}, err
	}
	if err := mgr.Delete(c.Context, chatID, imageID, req.ExpectedRevision); err != nil {
		return Empty{}, err
	}
	return Empty{}, nil
}

func (h *handlers) saveChatImage(c *Call, req ChatImageGalleryRequest) (EntityMediaAssetResponse, error) {
	chatID, imageID, mgr, err := chatImageTarget(c)
	if err != nil {
		return EntityMediaAssetResponse{}, err
	}
	asset, err := mgr.SaveToGallery(c.Context, chatID, imageID, req.EntityKind, req.EntityID, req.Tags, req.Avatar)
	if err != nil {
		return EntityMediaAssetResponse{}, err
	}
	return entityMediaAssetFrom(asset), nil
}

func chatImageMoveNeighborDTO(n *ChatImageMoveNeighbor) *images.Neighbor {
	if n == nil {
		return nil
	}
	return &images.Neighbor{Kind: n.Kind, ID: n.ID}
}

func (h *handlers) moveChatImage(c *Call, req ChatImageMoveRequest) (ChatImageResponse, error) {
	chatID, imageID, mgr, err := chatImageTarget(c)
	if err != nil {
		return ChatImageResponse{}, err
	}
	moved, err := mgr.Move(c.Context, chatID, imageID, req.ExpectedRevision,
		chatImageMoveNeighborDTO(req.Before), chatImageMoveNeighborDTO(req.After))
	if err != nil {
		return ChatImageResponse{}, err
	}
	return chatImageFrom(moved), nil
}

func (h *handlers) anchorChatImage(c *Call, req ChatImageAnchorRequest) (ChatImageResponse, error) {
	chatID, imageID, mgr, err := chatImageTarget(c)
	if err != nil {
		return ChatImageResponse{}, err
	}
	updated, err := mgr.SetAnchor(c.Context, chatID, imageID, req.ExpectedRevision, req.AnchorTurnID)
	if err != nil {
		return ChatImageResponse{}, err
	}
	return chatImageFrom(updated), nil
}

func (h *handlers) deleteChatImageGroup(c *Call, req LibraryDeleteRequest) (ChatImageGroupDeleteResponse, error) {
	chatID, imageID, mgr, err := chatImageTarget(c)
	if err != nil {
		return ChatImageGroupDeleteResponse{}, err
	}
	deleted, err := mgr.DeleteGroup(c.Context, chatID, imageID, req.ExpectedRevision)
	if err != nil {
		return ChatImageGroupDeleteResponse{}, err
	}
	if deleted == nil {
		deleted = []string{}
	}
	return ChatImageGroupDeleteResponse{DeletedIDs: deleted}, nil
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
	// An in-place regenerate puts another picture behind the same URL, so a
	// cached copy is checked before each use. The file name is new each time.
	tag := sha256.Sum256([]byte(img.StoragePath))
	etag := `"` + hex.EncodeToString(tag[:8]) + `"`
	w.Header().Set("Cache-Control", "private, no-cache")
	w.Header().Set("ETag", etag)
	if c.Request.Header.Get("If-None-Match") == etag {
		w.WriteHeader(http.StatusNotModified)
		return nil
	}
	w.Header().Set("Content-Type", img.MIME)
	w.Header().Set("Content-Length", strconv.FormatInt(info.Size(), 10))
	w.WriteHeader(http.StatusOK)
	_, err = io.Copy(w, file)
	return err
}
