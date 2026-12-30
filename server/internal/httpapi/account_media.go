package httpapi

import (
	"context"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/media"
)

// largestMedia is how many owners GET /account/media names.
const largestMedia = 10

// AccountMediaResponse is GET /account/media.
type AccountMediaResponse struct {
	Bytes      int64 `json:"bytes"`
	LimitBytes int64 `json:"limit_bytes"` // 0 no limit
	// Kinds maps images (pictures in chats), audio (speech in chats),
	// gallery/character and gallery/universe to their bytes.
	Kinds map[string]int64 `json:"kinds"`
	// Largest are the chats and cards that take the most, largest first.
	Largest []MediaOwnerSize `json:"largest"`
	// Audio are all chats with spoken audio, largest first.
	Audio []MediaOwnerSize `json:"audio"`
}

// MediaOwnerSize is what one kind of media takes in one chat or card.
type MediaOwnerSize struct {
	Kind  string `json:"kind"`
	ID    string `json:"id"`
	Bytes int64  `json:"bytes"`
}

func (h *handlers) accountMedia(c *Call, _ NoRequest) (AccountMediaResponse, error) {
	mgr, err := entityMediaManager(c)
	if err != nil {
		return AccountMediaResponse{}, err
	}
	used, err := mgr.Usage(c.Context)
	if err != nil {
		return AccountMediaResponse{}, err
	}
	limit, err := h.deps.Auth.MediaLimit(c.Context, c.Auth.Account.ID)
	if err != nil {
		return AccountMediaResponse{}, err
	}
	out := AccountMediaResponse{Bytes: used.Total(), LimitBytes: limit, Kinds: map[string]int64{}, Largest: []MediaOwnerSize{}, Audio: []MediaOwnerSize{}}
	for owner, bytes := range used {
		out.Kinds[owner.Kind] += bytes
	}
	for i, o := range used.Largest(len(used)) {
		size := MediaOwnerSize{Kind: o.Kind, ID: o.ID, Bytes: o.Bytes}
		if i < largestMedia {
			out.Largest = append(out.Largest, size)
		}
		if o.Kind == media.AudioKind {
			out.Audio = append(out.Audio, size)
		}
	}
	return out, nil
}

// newProfileMediaLimit is the media limit an added account starts with.
func (h *handlers) newProfileMediaLimit(ctx context.Context) (int64, error) {
	if h.deps.Resolver == nil {
		return 0, nil
	}
	value, _, err := h.deps.Resolver.ApplicationValue(ctx, "media.new_profile_limit_bytes")
	if err != nil {
		return 0, err
	}
	switch n := value.(type) {
	case nil:
		return 0, nil
	case float64:
		return int64(n), nil
	case int64:
		return n, nil
	case int:
		return int64(n), nil
	}
	return 0, apperr.Validation("invalid system config", "media.new_profile_limit_bytes")
}
