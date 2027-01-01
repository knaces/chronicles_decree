package httpapi

import "chronicles-decree/server/internal/images"

// ChatImagesResponse is GET /chats/{id}/images: one ascending page of chat
// image rows with a before-position cursor. Storage paths stay server-internal.
type ChatImagesResponse struct {
	Images             []ChatImageResponse `json:"images"`
	HasMore            bool                `json:"has_more"`
	NextBeforePosition int64               `json:"next_before_position,omitempty"`
}

// chatImageFrom maps an images manager row to its wire DTO, copying the anchor
// pointer so the response never aliases manager state and never exposes the
// stored media path.
func chatImageFrom(img images.Image) ChatImageResponse {
	var anchor *string
	if img.AnchorTurnID != nil {
		v := *img.AnchorTurnID
		anchor = &v
	}
	return ChatImageResponse{
		ID:           img.ID,
		ShortID:      img.ShortID,
		Tags:         append([]string{}, img.Tags...),
		Position:     img.Position,
		AnchorTurnID: anchor,
		VariantOf:    img.VariantOf,
		Status:       img.Status,
		Origin:       img.Origin,
		ReplyRowID:   img.ReplyRowID,
		Background:   img.Background,
		Removed:      img.Removed,
		Prompt:       img.Prompt,
		Negative:     img.Negative,
		Focus:        img.Focus,
		Width:        img.Width,
		Height:       img.Height,
		FileWidth:    img.FileWidth,
		FileHeight:   img.FileHeight,
		Seed:         img.Seed,
		Steps:        img.Steps,
		Cfg:          img.Cfg,
		Provider:     img.Provider,
		Model:        img.Model,
		Mime:         img.MIME,
		Error:        img.Error,
		CreatedAt:    img.CreatedAt,
		UpdatedAt:    img.UpdatedAt,
		Revision:     img.Revision,
	}
}

func chatImagesFrom(list []images.Image) []ChatImageResponse {
	out := make([]ChatImageResponse, 0, len(list))
	for _, img := range list {
		out = append(out, chatImageFrom(img))
	}
	return out
}

// ChatImageUpdateRequest is PUT /chats/{id}/images/{imageID}: full replacement
// of the editable metadata fields with revision CAS. Generation provenance
// (dimensions, seed, steps, cfg, provider, model, status, anchor, variant,
// origin) is immutable here.
type ChatImageUpdateRequest struct {
	ExpectedRevision int64    `json:"expected_revision"`
	ShortID          string   `json:"short_id,omitempty"` // empty keeps it
	Tags             []string `json:"tags"`
	Prompt           string   `json:"prompt"`
	Negative         string   `json:"negative"`
	Focus            string   `json:"focus"`
}

// ChatImageGalleryRequest is POST /chats/{id}/images/{imageID}/gallery: copies
// the picture and how it was made into a gallery. EntityKind is "character" or
// "universe". Tags replace those of the picture; Avatar puts it first.
type ChatImageGalleryRequest struct {
	EntityKind string    `json:"entity_kind"`
	EntityID   string    `json:"entity_id"`
	Tags       *[]string `json:"tags,omitempty"`
	Avatar     bool      `json:"avatar,omitempty"`
}

// ChatImageAnchorRequest is PUT /chats/{id}/images/{imageID}/anchor: sets the
// anchor boundary row id or detaches with explicit null (`anchor_turn_id` is
// required by the generated strict Zod request; Go nil also accepts omitted)
// with revision CAS. A detached anchor stays SQL NULL and never re-resolves
// the latest boundary.
type ChatImageAnchorRequest struct {
	ExpectedRevision int64   `json:"expected_revision"`
	AnchorTurnID     *string `json:"anchor_turn_id"`
}

// ChatImageMoveNeighbor is one positional neighbor for an image row move: a
// committed chat row or a chat image row id (kind row|image).
type ChatImageMoveNeighbor struct {
	Kind string `json:"kind"`
	ID   string `json:"id"`
}

// ChatImageMoveRequest is POST /chats/{id}/images/{imageID}/move: repositions
// an image row before and/or after a row or image neighbor with revision CAS.
type ChatImageMoveRequest struct {
	ExpectedRevision int64                  `json:"expected_revision"`
	Before           *ChatImageMoveNeighbor `json:"before,omitempty"`
	After            *ChatImageMoveNeighbor `json:"after,omitempty"`
}

// ChatImageGroupDeleteResponse is POST /chats/{id}/images/{imageID}/group-delete:
// deleted row ids in deterministic (position, id) ascending order.
type ChatImageGroupDeleteResponse struct {
	DeletedIDs []string `json:"deleted_ids"`
}
