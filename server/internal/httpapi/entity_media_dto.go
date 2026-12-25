package httpapi

import "chronicles-decree/server/internal/media"

// EntityMediaAssetResponse is one entity gallery asset served by the HTTP
// edge. Storage paths stay server-internal.
type EntityMediaAssetResponse struct {
	ID        string   `json:"id"`
	Mime      string   `json:"mime"`
	SizeBytes int64    `json:"size_bytes"`
	Tags      []string `json:"tags"`
	Note      string   `json:"note"`
	CreatedAt int64    `json:"created_at"`
	UpdatedAt int64    `json:"updated_at"`
	Revision  int64    `json:"revision"`
}

// EntityMediaListResponse is GET /characters/{id}/media and
// GET /universes/{id}/media.
type EntityMediaListResponse struct {
	Assets []EntityMediaAssetResponse `json:"assets"`
}

// EntityMediaUpdateRequest is PUT .../media/{assetID}.
type EntityMediaUpdateRequest struct {
	ExpectedRevision int64    `json:"expected_revision"`
	Tags             []string `json:"tags"`
	Note             string   `json:"note"`
}

// entityMediaAssetFrom maps a media manager asset to its wire DTO, keeping
// Tags a non-nil slice.
func entityMediaAssetFrom(asset media.Asset) EntityMediaAssetResponse {
	tags := append([]string{}, asset.Tags...)
	return EntityMediaAssetResponse{
		ID:        asset.ID,
		Mime:      asset.MIME,
		SizeBytes: asset.SizeBytes,
		Tags:      tags,
		Note:      asset.Note,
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
