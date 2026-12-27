package httpapi

// GuidedScopeResponse describes one effective guided scope kind in the
// catalog.
type GuidedScopeResponse struct {
	Kind             string   `json:"kind"`
	Label            string   `json:"label"`
	Description      string   `json:"description,omitempty"`
	NextKinds        []string `json:"next_kinds,omitempty"`
	TemplateSource   string   `json:"template_source"`
	SchemaSource     string   `json:"schema_source"`
	RequestOverrides bool     `json:"request_overrides"`
	ConnectionNeeded bool     `json:"connection_required"`
	ProfileTemplate  bool     `json:"profile_template_override"`
	ProfileSchema    bool     `json:"profile_schema_override"`
	ShippedVersion   string   `json:"shipped_version,omitempty"`
	// Research marks a kind that takes sources and web search.
	Research bool `json:"research,omitempty"`
	// Styles are the chat types the kind can be written for.
	Styles []string `json:"styles,omitempty"`
}

// GuidedOverrideStateResponse reports which profile overrides are active.
type GuidedOverrideStateResponse struct {
	Template bool `json:"template"`
	Schema   bool `json:"schema"`
}

// GuidedShippedResponse is what a kind uses without any override.
type GuidedShippedResponse struct {
	Template string         `json:"template"`
	Schema   map[string]any `json:"schema"`
}

// GuidedCatalogResponse is GET /guided: effective kinds, templates, schemas,
// and source info (shipped vs profile overrides), with the shipped texts an
// override starts from.
type GuidedCatalogResponse struct {
	Scopes         []GuidedScopeResponse                  `json:"scopes"`
	Templates      map[string]string                      `json:"templates"`
	Schemas        map[string]map[string]any              `json:"schemas"`
	Shipped        map[string]GuidedShippedResponse       `json:"shipped"`
	Overrides      map[string]GuidedOverrideStateResponse `json:"overrides"`
	ConnectionID   string                                 `json:"connection_id,omitempty"`
	CatalogVersion string                                 `json:"catalog_version"`
	// WebSearchProtocols are the API protocols whose provider can search the
	// web for a guided request.
	WebSearchProtocols []string `json:"web_search_protocols"`
}

// GuidedSource is one text picked as material: a page read by
// POST /guided/page, or pasted text without an address.
type GuidedSource struct {
	URL   string `json:"url,omitempty"`
	Title string `json:"title,omitempty"`
	Text  string `json:"text"`
}

// GuidedPageRequest is POST /guided/page.
type GuidedPageRequest struct {
	URL string `json:"url"`
}

// GuidedPageResponse is the readable text of one public web page. The text is
// untrusted and plain, never HTML.
type GuidedPageResponse struct {
	URL       string `json:"url"`
	Title     string `json:"title"`
	Text      string `json:"text"`
	Truncated bool   `json:"truncated"`
}

// GuidedPreviewRequest is POST /guided/preview: strict synchronous render and
// fit check input. template/schema are one-shot request overrides.
type GuidedPreviewRequest struct {
	Kind         string         `json:"kind"`
	Brief        string         `json:"brief"`
	Template     string         `json:"template,omitempty"`
	Schema       string         `json:"schema,omitempty"`
	ConnectionID string         `json:"connection_id,omitempty"`
	Context      string         `json:"context,omitempty"`
	Sources      []GuidedSource `json:"sources,omitempty"`
	WebSearch    bool           `json:"web_search,omitempty"`
	// Style is the chat type the result is written for; empty for none.
	Style string `json:"style,omitempty"`
}

// GuidedPreviewBlockResponse is one rendered message block and token count.
type GuidedPreviewBlockResponse struct {
	Name   string `json:"name"`
	Role   string `json:"role"`
	Text   string `json:"text"`
	Tokens int    `json:"tokens"`
}

// GuidedPreviewResponse is the synchronous preview result (no provider call,
// no action record, no mutation).
type GuidedPreviewResponse struct {
	Kind           string                       `json:"kind"`
	Prompt         string                       `json:"prompt"`
	PromptTokens   int                          `json:"prompt_tokens"`
	ContextSize    int                          `json:"context_size"`
	OutputCap      int                          `json:"output_cap"`
	Fits           bool                         `json:"fits"`
	Reason         string                       `json:"reason,omitempty"`
	Blocks         []GuidedPreviewBlockResponse `json:"blocks"`
	TemplateSource string                       `json:"template_source"`
	SchemaSource   string                       `json:"schema_source"`
	ConnectionID   string                       `json:"connection_id"`
}

// GuidedInvalidDetails is the 422 guided_invalid error details shape (stream
// error event data carries the same keys).
type GuidedInvalidDetails struct {
	Kind             string                     `json:"kind,omitempty"`
	Reason           string                     `json:"reason,omitempty"`
	Message          string                     `json:"message,omitempty"`
	RawTail          string                     `json:"raw_tail,omitempty"`
	FinishReason     string                     `json:"finish_reason,omitempty"`
	ResponseID       string                     `json:"response_id,omitempty"`
	Truncated        bool                       `json:"truncated,omitempty"`
	TruncationCause  string                     `json:"truncation_cause,omitempty"`
	ValidationErrors []GuidedFieldErrorResponse `json:"validation_errors,omitempty"`
}

// GuidedFieldErrorResponse is one artifact validation error.
type GuidedFieldErrorResponse struct {
	Path    string `json:"path"`
	Message string `json:"message"`
}
