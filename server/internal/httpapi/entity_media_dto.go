package httpapi

import (
	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/images"
	"chronicles-decree/server/internal/media"
	"chronicles-decree/server/internal/space"
	"chronicles-decree/server/internal/universe"
)

// EntityMediaAssetResponse is one entity gallery asset served by the HTTP
// edge. Storage paths stay server-internal.
type EntityMediaAssetResponse struct {
	ID        string   `json:"id"`
	ShortID   string   `json:"short_id"`
	Mime      string   `json:"mime"`
	SizeBytes int64    `json:"size_bytes"`
	Tags      []string `json:"tags"`
	Note      string   `json:"note"`
	// Made is how a generated picture was made.
	Made *EntityMediaMade `json:"made,omitempty"`
	// Sound is what a browser measured of a track.
	Sound     *media.Sound `json:"sound,omitempty"`
	CreatedAt int64        `json:"created_at"`
	UpdatedAt int64        `json:"updated_at"`
	Revision  int64        `json:"revision"`
}

// EntityMediaMade is how a picture was generated. Seed 0 was left to the
// provider.
type EntityMediaMade struct {
	Prompt   string  `json:"prompt"`
	Negative string  `json:"negative,omitempty"`
	Width    int     `json:"width,omitempty"`
	Height   int     `json:"height,omitempty"`
	Seed     int64   `json:"seed,omitempty"`
	Steps    int     `json:"steps,omitempty"`
	Cfg      float64 `json:"cfg,omitempty"`
	Provider string  `json:"provider,omitempty"`
	Model    string  `json:"model,omitempty"`
	// ChatID and ReplyRowID say which chat and reply a track was made for.
	ChatID     string `json:"chat_id,omitempty"`
	ReplyRowID string `json:"reply_row_id,omitempty"`
}

// EntityMediaListResponse is GET /characters/{id}/media and
// GET /universes/{id}/media.
type EntityMediaListResponse struct {
	Assets []EntityMediaAssetResponse `json:"assets"`
}

// EntityMediaUpdateRequest is PUT .../media/{assetID}.
type EntityMediaUpdateRequest struct {
	ExpectedRevision int64    `json:"expected_revision"`
	ShortID          string   `json:"short_id,omitempty"` // empty keeps it
	Tags             []string `json:"tags"`
	Note             string   `json:"note"`
}

// EntityAvatarsResponse is GET /media/avatars: the first picture of every
// gallery that has one. A character bundled with a universe is listed as
// universe `<universe id>.<key>`. Covers are the pictures of scenarios.
type EntityAvatarsResponse struct {
	Avatars []media.Avatar        `json:"avatars"`
	Covers  []space.ScenarioCover `json:"covers"`
}

// CardPicturePromptRequest is POST /media/picture-prompt: one card as it stands
// in an editor, saved or not. A character bundled with a universe is a character.
type CardPicturePromptRequest struct {
	Character *character.SheetInput `json:"character,omitempty"`
	Universe  *universe.CardInput   `json:"universe,omitempty"`
}

// PictureAvatarsResponse is POST /media/picture-avatars: the avatars that would
// go along with a picture, in the order they are sent.
type PictureAvatarsResponse struct {
	Avatars []images.AvatarReference `json:"avatars"`
}

// entityMediaAssetFrom maps a media manager asset to its wire DTO, keeping
// Tags a non-nil slice.
func entityMediaAssetFrom(asset media.Asset) EntityMediaAssetResponse {
	tags := append([]string{}, asset.Tags...)
	return EntityMediaAssetResponse{
		ID:        asset.ID,
		ShortID:   asset.ShortID,
		Mime:      asset.MIME,
		SizeBytes: asset.SizeBytes,
		Tags:      tags,
		Note:      asset.Note,
		Made:      (*EntityMediaMade)(asset.Made),
		Sound:     asset.Sound,
		CreatedAt: asset.CreatedAt,
		UpdatedAt: asset.UpdatedAt,
		Revision:  asset.Revision,
	}
}

// EntityMediaReorderRequest is POST .../media/reorder. AssetIDs must list
// every gallery asset once.
type EntityMediaReorderRequest struct {
	AssetIDs []string `json:"asset_ids"`
}

// EntityMediaTagsRequest is POST .../media/tags.
type EntityMediaTagsRequest struct {
	AssetIDs []string `json:"asset_ids"`
	Add      []string `json:"add,omitempty"`
	Remove   []string `json:"remove,omitempty"`
}
