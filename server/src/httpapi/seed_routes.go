package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/chat"
	"chronicles-decree/server/src/compressor"
	"chronicles-decree/server/src/defaults"
	"chronicles-decree/server/src/seed"
)

// seedList is the profile seed provenance view: one entry per unit with its
// status and whether the shipped origin moved since it was seeded, plus the
// catalog-level prompt decision.
type seedList struct {
	Seeds  []seed.Status    `json:"seeds"`
	Update seed.UpdateState `json:"update"`
}

// seedReimportRequest selects the units to reset. An empty ids list means every
// unit; mode is "accept" (write) or "skip" (report only). Fields narrows one
// unit to specific dotted leaves (an empty list means every leaf).
type seedReimportRequest struct {
	IDs    []string            `json:"ids"`
	Fields map[string][]string `json:"fields,omitempty"`
	Mode   string              `json:"mode"`
}

type seedReimportResult struct {
	// Report lists which units were updated, unchanged, or skipped.
	Report seed.Report `json:"report"`
	// Seeds is the post-write provenance view, so a caller needs one request.
	Seeds []seed.Status `json:"seeds"`
	// Update is the post-write prompt decision.
	Update seed.UpdateState `json:"update"`
}

// getProfileSeeds returns the seed provenance and update prompt for the open
// profile.
func (h *handlers) getProfileSeeds(w http.ResponseWriter, r *http.Request) {
	if h.deps.Seeds == nil {
		writeError(w, fmt.Errorf("%w: profile seeds not wired", apperr.ErrNotConfigured))
		return
	}
	list, update, err := h.deps.Seeds.ListUpdate(r.Context())
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, seedList{Seeds: nonNilSeeds(list), Update: update})
}

// skipProfileSeeds records the profile's skip decision for the current shipped
// catalog version. It never writes a seed value.
func (h *handlers) skipProfileSeeds(w http.ResponseWriter, r *http.Request) {
	if h.deps.Seeds == nil {
		writeError(w, fmt.Errorf("%w: profile seeds not wired", apperr.ErrNotConfigured))
		return
	}
	list, update, err := h.deps.Seeds.Skip(r.Context())
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, seedList{Seeds: nonNilSeeds(list), Update: update})
}

func nonNilSeeds(list []seed.Status) []seed.Status {
	if list == nil {
		return []seed.Status{}
	}
	return list
}

// reimportProfileSeeds is the scoped reset: it applies the shipped origin to
// exactly the selected units (never the whole profile, never content).
func (h *handlers) reimportProfileSeeds(w http.ResponseWriter, r *http.Request) {
	if h.deps.Seeds == nil {
		writeError(w, fmt.Errorf("%w: profile seeds not wired", apperr.ErrNotConfigured))
		return
	}
	route(w, r, http.StatusOK, func(ctx context.Context, req seedReimportRequest) (any, error) {
		accept := false
		switch req.Mode {
		case "", "skip":
			accept = false
		case "accept":
			accept = true
		default:
			return nil, fmt.Errorf("%w: mode must be accept or skip", apperr.ErrValidation)
		}
		report, err := h.deps.Seeds.ReimportFields(ctx, seed.ReimportRequest{
			IDs:    req.IDs,
			Fields: req.Fields,
		}, accept)
		if err != nil {
			return nil, err
		}
		list, update, err := h.deps.Seeds.ListUpdate(ctx)
		if err != nil {
			return nil, err
		}
		return seedReimportResult{
			Report: report,
			Seeds:  nonNilSeeds(list),
			Update: update,
		}, nil
	})
}

// effectiveCompression is the resolved compression topic: the profile and the
// keep rate it maps to. The UI renders these instead of mirroring
// compressor.KeepForProfile.
type effectiveCompression struct {
	Profile  string  `json:"profile"`
	KeepRate float64 `json:"keep_rate"`
}

// effectiveConfig is the profile-level effective value for every family whose
// editor used to mirror shipped defaults. Values come from the same resolvers
// the request path uses; Seeds carries the provenance.
type effectiveConfig struct {
	Image            chat.ImageSettings        `json:"image"`
	History          chat.HistorySettings      `json:"history"`
	Party            chat.PartySettings        `json:"party"`
	Defaults         effectiveDefaults         `json:"defaults"`
	Scroll           defaults.Scroll           `json:"scroll"`
	ConnectionScroll defaults.ConnectionScroll `json:"connection_scroll"`
	Compression      effectiveCompression      `json:"compression"`
	Seeds            []seed.Status             `json:"seeds"`
}

// effectiveDefaults carries the values behind the editors: party is the
// built-in baseline, image is the resolved profile image layer. An editor can
// render inheritance without mirroring either in the browser.
type effectiveDefaults struct {
	Party chat.PartySettings `json:"party"`
	// Image is the resolved profile image layer (before connection/scenario
	// customization). New image connections snapshot it; editors prefill it.
	Image chat.ImageSettings `json:"image"`
}

// getEffectiveConfig returns the profile-effective values plus seed provenance.
// This is the server source for editor defaults and per-field inheritance; the
// browser must not recompute them.
func (h *handlers) getEffectiveConfig(w http.ResponseWriter, r *http.Request) {
	if h.deps.Chats == nil {
		writeError(w, fmt.Errorf("%w: chat manager not wired", apperr.ErrNotConfigured))
		return
	}
	ctx := r.Context()
	out := effectiveConfig{
		Image:   h.deps.Chats.ProfileImageSettings(ctx),
		History: h.deps.Chats.ProfileHistorySettings(ctx),
		Party:   h.deps.Chats.ProfilePartySettings(ctx),
		Defaults: effectiveDefaults{
			Party: chat.DefaultPartySettings(),
			Image: h.deps.Chats.ProfileImageDefaults(ctx),
		},
		Scroll:           h.effectiveScroll(ctx),
		ConnectionScroll: h.deps.Defaults.Connection.Scroll,
	}
	out.Compression = h.effectiveCompression(ctx)
	out.Seeds = []seed.Status{}
	if h.deps.Seeds != nil {
		list, err := h.deps.Seeds.List(ctx)
		if err != nil {
			writeError(w, err)
			return
		}
		if list != nil {
			out.Seeds = list
		}
	}
	writeJSON(w, http.StatusOK, out)
}

// effectiveScroll returns the materialized profile Scroll object, mirroring the
// engine's read rule (present value wins; absent falls back to the shipped
// block).
func (h *handlers) effectiveScroll(ctx context.Context) defaults.Scroll {
	fallback := h.deps.Defaults.User.Scroll
	if h.deps.Users == nil {
		return fallback
	}
	profile, err := h.deps.Users.Get(ctx)
	if err != nil || profile.Config == nil {
		return fallback
	}
	raw, ok := profile.Config["scroll"]
	if !ok || raw == nil {
		return fallback
	}
	encoded, err := json.Marshal(raw)
	if err != nil {
		return fallback
	}
	var stored defaults.Scroll
	if err := json.Unmarshal(encoded, &stored); err != nil {
		return fallback
	}
	return stored
}

// compressionConfig resolves the same compressor settings the worker uses:
// shipped app defaults overlaid with user.config.compressor.
func (h *handlers) compressionConfig(ctx context.Context) compressor.Config {
	base := compressor.ConfigFromDefaults(h.deps.Defaults.App.Compression)
	if h.deps.Users == nil {
		return base
	}
	profile, err := h.deps.Users.Get(ctx)
	if err != nil {
		return base
	}
	return compressor.ConfigFromProfile(profile.Config, base)
}

// effectiveCompression is the editor-facing profile/rate pair.
func (h *handlers) effectiveCompression(ctx context.Context) effectiveCompression {
	cfg := h.compressionConfig(ctx)
	return effectiveCompression{Profile: cfg.Profile, KeepRate: cfg.Rate}
}
