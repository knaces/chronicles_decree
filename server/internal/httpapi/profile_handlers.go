package httpapi

import (
	"errors"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/companion"
	"chronicles-decree/server/internal/seed"
	"chronicles-decree/server/internal/space"
)

func (h *handlers) profileEffective(c *Call, _ NoRequest) (ProfileEffectiveResponse, error) {
	if h.deps.Resolver == nil {
		return ProfileEffectiveResponse{}, apperr.Internal(errors.New("httpapi: resolver is not configured"))
	}
	if c.Space == nil || c.Space.Profile == nil {
		return ProfileEffectiveResponse{}, apperr.Internal(errors.New("httpapi: space is not available"))
	}
	values, err := h.deps.Resolver.ProfileEffective(c.Context, c.Space.Profile)
	if err != nil {
		return ProfileEffectiveResponse{}, err
	}
	if values == nil {
		values = map[string]any{}
	}
	available, _, err := h.deps.Resolver.ApplicationValue(c.Context, "compression.server.enabled")
	if err != nil {
		return ProfileEffectiveResponse{}, err
	}
	endpoint, _, err := h.deps.Resolver.ApplicationValue(c.Context, "compression.server.endpoint")
	if err != nil {
		return ProfileEffectiveResponse{}, err
	}
	block := ""
	// An explicit endpoint is another sidecar than the one supervised here.
	if endpoint == nil || endpoint == "" {
		switch h.deps.Companion.Status().State {
		case companion.StateNotSetUp:
			block = "not_installed"
		case companion.StateOff:
			block = "off"
		}
	}
	return ProfileEffectiveResponse{
		Values:                     values,
		ServerCompressionAvailable: available == true,
		ServerCompressionReady:     available == true && c.Space.ServerCompressionReady(c.Context),
		ServerCompressionBlock:     block,
	}, nil
}

func (h *handlers) profileVectors(c *Call, _ NoRequest) (space.VectorStatus, error) {
	if c.Space == nil {
		return space.VectorStatus{}, apperr.Internal(errors.New("httpapi: space is not available"))
	}
	return c.Space.Vectors(c.Context), nil
}

func (h *handlers) defaults(c *Call, _ NoRequest) (DefaultsResponse, error) {
	if h.deps.Defaults == nil {
		return DefaultsResponse{}, apperr.Internal(errors.New("httpapi: defaults manager is not configured"))
	}
	if c.Space == nil || c.Space.Seeds == nil {
		return DefaultsResponse{}, apperr.Internal(errors.New("httpapi: seed manager is not available"))
	}
	catalogHash := c.Space.Seeds.CatalogHash()
	skipped, err := c.Space.Seeds.Skipped(c.Context, catalogHash)
	if err != nil {
		return DefaultsResponse{}, err
	}
	provenance, err := c.Space.Seeds.Provenance(c.Context)
	if err != nil {
		return DefaultsResponse{}, err
	}
	defines := h.deps.Defaults.Defines()
	defineDTOs := make([]DefaultsDefine, 0, len(defines))
	for _, d := range defines {
		defineDTOs = append(defineDTOs, DefaultsDefine{Path: d.Path, Format: d.Format})
	}
	return DefaultsResponse{
		Configs:     h.deps.Defaults.Catalogs(),
		Defines:     defineDTOs,
		CatalogHash: catalogHash,
		Skipped:     skipped,
		Provenance:  provenance,
	}, nil
}

func (h *handlers) getProfileConfig(c *Call, _ NoRequest) (ProfileConfigResponse, error) {
	if c.Space == nil || c.Space.Profile == nil {
		return ProfileConfigResponse{}, apperr.Internal(errors.New("httpapi: space is not available"))
	}
	snap, err := c.Space.Profile.Get(c.Context)
	if err != nil {
		return ProfileConfigResponse{}, err
	}
	if err := c.Space.Profile.ValidateStored(snap.Values); err != nil {
		return ProfileConfigResponse{}, err
	}
	values := snap.Values
	if values == nil {
		values = map[string]any{}
	}
	return ProfileConfigResponse{Values: values, Revision: snap.Revision}, nil
}

func (h *handlers) patchProfileConfig(c *Call, req ProfileConfigPatchRequest) (ProfileConfigResponse, error) {
	if c.Space == nil || c.Space.Profile == nil {
		return ProfileConfigResponse{}, apperr.Internal(errors.New("httpapi: space is not available"))
	}
	snap, err := c.Space.Profile.Patch(c.Context, req.ExpectedRevision, req.Patch, req.Clear)
	if err != nil {
		return ProfileConfigResponse{}, err
	}
	values := snap.Values
	if values == nil {
		values = map[string]any{}
	}
	return ProfileConfigResponse{Values: values, Revision: snap.Revision}, nil
}

func (h *handlers) applySeeds(c *Call, _ Empty) (SeedsApplyResponse, error) {
	if c.Space == nil || c.Space.Seeds == nil {
		return SeedsApplyResponse{}, apperr.Internal(errors.New("httpapi: seed manager is not available"))
	}
	applied, err := c.Space.Seeds.ApplyMissing(c.Context)
	if err != nil {
		return SeedsApplyResponse{}, err
	}
	if applied == nil {
		applied = []string{}
	}
	return SeedsApplyResponse{Applied: applied, CatalogHash: c.Space.Seeds.CatalogHash()}, nil
}

func (h *handlers) skipSeeds(c *Call, _ Empty) (SeedsSkipResponse, error) {
	if c.Space == nil || c.Space.Seeds == nil {
		return SeedsSkipResponse{}, apperr.Internal(errors.New("httpapi: seed manager is not available"))
	}
	hash := c.Space.Seeds.CatalogHash()
	if err := c.Space.Seeds.Skip(c.Context, hash); err != nil {
		return SeedsSkipResponse{}, err
	}
	skipped, err := c.Space.Seeds.Skipped(c.Context, hash)
	if err != nil {
		return SeedsSkipResponse{}, err
	}
	return SeedsSkipResponse{Skipped: skipped, CatalogHash: hash}, nil
}

func (h *handlers) reimportSeeds(c *Call, req SeedsReimportRequest) (SeedsReimportResponse, error) {
	if c.Space == nil || c.Space.Seeds == nil || c.Space.Profile == nil {
		return SeedsReimportResponse{}, apperr.Internal(errors.New("httpapi: space is not available"))
	}
	applied, err := c.Space.Seeds.Reimport(c.Context, req.Units, req.Leaves)
	if err != nil {
		return SeedsReimportResponse{}, err
	}
	if applied == nil {
		applied = []string{}
	}
	snap, err := c.Space.Profile.Get(c.Context)
	if err != nil {
		return SeedsReimportResponse{}, err
	}
	values := snap.Values
	if values == nil {
		values = map[string]any{}
	}
	return SeedsReimportResponse{
		Applied:     applied,
		Values:      values,
		Revision:    snap.Revision,
		CatalogHash: c.Space.Seeds.CatalogHash(),
	}, nil
}

func (h *handlers) resetProfile(c *Call, req ProfileResetRequest) (ProfileResetResponse, error) {
	if c.Space == nil || c.Space.Seeds == nil || c.Space.Profile == nil {
		return ProfileResetResponse{}, apperr.Internal(errors.New("httpapi: space is not available"))
	}
	opts := seed.ResetOptions{
		DropConnections: req.KeepConnections != nil && !*req.KeepConnections,
		DropSecrets:     req.KeepSecrets != nil && !*req.KeepSecrets,
	}
	if err := c.Space.Seeds.ResetProfile(c.Context, opts); err != nil {
		return ProfileResetResponse{}, err
	}
	if c.Space.UIState != nil {
		c.Space.UIState.PublishReset()
	}
	snap, err := c.Space.Profile.Get(c.Context)
	if err != nil {
		return ProfileResetResponse{}, err
	}
	values := snap.Values
	if values == nil {
		values = map[string]any{}
	}
	return ProfileResetResponse{
		Values:      values,
		Revision:    snap.Revision,
		CatalogHash: c.Space.Seeds.CatalogHash(),
	}, nil
}
