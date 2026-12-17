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
		Position:     img.Position,
		AnchorTurnID: anchor,
		VariantOf:    img.VariantOf,
		Status:       img.Status,
		Origin:       img.Origin,
		Prompt:       img.Prompt,
		Negative:     img.Negative,
		Focus:        img.Focus,
		Width:        img.Width,
		Height:       img.Height,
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
