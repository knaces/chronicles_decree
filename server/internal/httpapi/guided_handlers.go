package httpapi

import (
	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/guided"
	"chronicles-decree/server/internal/webfetch"
)

func guidedOf(c *Call) (*guided.Manager, error) {
	if c.Space == nil || c.Space.Guided == nil {
		return nil, apperr.NotConfigured("guided manager is not configured")
	}
	return c.Space.Guided, nil
}

func (h *handlers) getGuidedCatalog(c *Call, _ NoRequest) (GuidedCatalogResponse, error) {
	mgr, err := guidedOf(c)
	if err != nil {
		return GuidedCatalogResponse{}, err
	}
	catalog, err := mgr.Catalog(c.Context)
	if err != nil {
		return GuidedCatalogResponse{}, err
	}
	out := GuidedCatalogResponse{
		Scopes:             make([]GuidedScopeResponse, 0, len(catalog.Scopes)),
		Templates:          catalog.Templates,
		Schemas:            catalog.Schemas,
		Shipped:            make(map[string]GuidedShippedResponse, len(catalog.Shipped)),
		Overrides:          make(map[string]GuidedOverrideStateResponse, len(catalog.ProfileOverrides)),
		ConnectionID:       catalog.ConnectionID,
		CatalogVersion:     catalog.CatalogVersion,
		WebSearchProtocols: append([]string{}, catalog.WebSearchProtocols...),
	}
	for _, scope := range catalog.Scopes {
		out.Scopes = append(out.Scopes, GuidedScopeResponse{
			Kind:             scope.Kind,
			Label:            scope.Label,
			Description:      scope.Description,
			NextKinds:        scope.NextKinds,
			TemplateSource:   scope.TemplateSource,
			SchemaSource:     scope.SchemaSource,
			RequestOverrides: scope.RequestOverrides,
			ConnectionNeeded: scope.ConnectionNeeded,
			ProfileTemplate:  scope.ProfileTemplate,
			ProfileSchema:    scope.ProfileSchema,
			ShippedVersion:   scope.ShippedVersion,
			Research:         scope.Research,
			Styles:           scope.Styles,
		})
	}
	for kind, shipped := range catalog.Shipped {
		out.Shipped[kind] = GuidedShippedResponse(shipped)
	}
	for kind, state := range catalog.ProfileOverrides {
		out.Overrides[kind] = GuidedOverrideStateResponse{Template: state.Template, Schema: state.Schema}
	}
	if out.Templates == nil {
		out.Templates = map[string]string{}
	}
	if out.Schemas == nil {
		out.Schemas = map[string]map[string]any{}
	}
	return out, nil
}

func (h *handlers) guidedPreview(c *Call, req GuidedPreviewRequest) (GuidedPreviewResponse, error) {
	mgr, err := guidedOf(c)
	if err != nil {
		return GuidedPreviewResponse{}, err
	}
	sources := make([]guided.Source, 0, len(req.Sources))
	for _, source := range req.Sources {
		sources = append(sources, guided.Source(source))
	}
	preview, err := mgr.Preview(c.Context, guided.Request{
		Kind:         req.Kind,
		Brief:        req.Brief,
		Template:     req.Template,
		Schema:       req.Schema,
		ConnectionID: req.ConnectionID,
		Context:      req.Context,
		Sources:      sources,
		WebSearch:    req.WebSearch,
		Style:        req.Style,
	})
	if err != nil {
		return GuidedPreviewResponse{}, err
	}
	blocks := make([]GuidedPreviewBlockResponse, 0, len(preview.Blocks))
	for _, block := range preview.Blocks {
		blocks = append(blocks, GuidedPreviewBlockResponse{
			Name: block.Name, Role: block.Role, Text: block.Text, Tokens: block.Tokens,
		})
	}
	return GuidedPreviewResponse{
		Kind:           preview.Kind,
		Prompt:         preview.Prompt,
		PromptTokens:   preview.PromptTokens,
		ContextSize:    preview.ContextSize,
		OutputCap:      preview.OutputCap,
		Fits:           preview.Fits,
		Reason:         preview.Reason,
		Blocks:         blocks,
		TemplateSource: preview.TemplateSource,
		SchemaSource:   preview.SchemaSource,
		ConnectionID:   preview.ConnectionID,
	}, nil
}

// guidedPage reads one public web page as text for the user to pick from. It
// stores nothing and calls no provider.
func (h *handlers) guidedPage(c *Call, req GuidedPageRequest) (GuidedPageResponse, error) {
	page, err := webfetch.NewFetcher().Page(c.Context, req.URL)
	if err != nil {
		return GuidedPageResponse{}, err
	}
	return GuidedPageResponse(page), nil
}
