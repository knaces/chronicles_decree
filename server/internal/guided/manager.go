// Package guided owns scope-kind template/schema generation: the kind
// registry, shipped define + profile/request override resolution, template
// rendering, JSON extraction, schema/artifact validation, synchronous preview,
// and the guided/artifact job executor. It never writes library or chat data.
package guided

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"slices"
	"sort"
	"strings"
	"time"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/config"
	"chronicles-decree/server/internal/defaults"
	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/jsonschema"
	"chronicles-decree/server/internal/provider"
)

// Options configures a guided Manager.
type Options struct {
	Defines         *defaults.Manager
	Profile         *config.ProfileConfig
	Providers       *provider.Manager
	ProfileSettings func(ctx context.Context) (generation.ProfileSettings, error)
	EnterPool       func(ctx context.Context, identityKey string) (func(), error)
	NoteThrottle    func(identityKey string, retryAfter time.Duration, refused bool) time.Duration
	NoteSuccess     func(identityKey string)
}

// Manager owns guided resolution, preview, and card job execution for one
// profile space.
type Manager struct {
	opts     Options
	registry *Registry
}

// New builds a guided manager from the shipped defines and registers every
// shipped kind with its parser/validator. Invalid or missing shipped defines
// fail construction (and therefore space open).
func New(opts Options) (*Manager, error) {
	if opts.Defines == nil {
		return nil, errors.New("guided: defaults manager is required")
	}
	shipped := map[string]defaults.GuidedDefine{}
	for _, def := range opts.Defines.GuidedDefines() {
		shipped[def.Kind] = def
	}
	registry := NewRegistry()
	seen := map[string]bool{}
	for _, spec := range builtinKindSpecs() {
		def, ok := shipped[spec.Kind]
		if !ok {
			return nil, fmt.Errorf("guided: missing shipped define for kind %q", spec.Kind)
		}
		spec.ShippedTemplate = def.Template
		spec.ShippedSchema = def.Schema
		spec.Styles = def.Styles
		if err := registry.Register(spec); err != nil {
			return nil, fmt.Errorf("guided: register kind %q: %w", spec.Kind, err)
		}
		registry.entries[spec.Kind].version = def.Version
		seen[spec.Kind] = true
	}
	for kind := range shipped {
		if !seen[kind] {
			return nil, fmt.Errorf("guided: shipped define kind %q has no registered parser", kind)
		}
	}
	return &Manager{opts: opts, registry: registry}, nil
}

// Registry exposes the kind registry for extension (new kinds register here).
func (m *Manager) Registry() *Registry {
	if m == nil {
		return nil
	}
	return m.registry
}

// Request is one guided preview or card generation input.
type Request struct {
	Kind         string
	Brief        string
	Template     string // per-request template override (non-empty wins)
	Schema       string // per-request schema JSON override (non-empty wins)
	ConnectionID string // per-request connection override
	Context      string // optional {{CONTEXT}} reference context (not persisted)
	Inputs       map[string]string
	Sources      []Source // texts the user picked as material
	WebSearch    bool     // let the provider search the web
	Style        string   // chat type the result is written for; empty for none
	Files        []File   // PDF pages sent as they are
}

type cardPayload struct {
	Kind         string   `json:"kind"`
	Brief        string   `json:"brief"`
	Template     string   `json:"template"`
	Schema       string   `json:"schema"`
	ConnectionID string   `json:"connection_id"`
	Context      string   `json:"context,omitempty"`
	Sources      []Source `json:"sources,omitempty"`
	WebSearch    bool     `json:"web_search,omitempty"`
	Style        string   `json:"style,omitempty"`
	Files        []File   `json:"files,omitempty"`
}

func (p cardPayload) request() Request {
	return Request{
		Kind:         p.Kind,
		Brief:        p.Brief,
		Template:     p.Template,
		Schema:       p.Schema,
		ConnectionID: p.ConnectionID,
		Context:      p.Context,
		Sources:      p.Sources,
		WebSearch:    p.WebSearch,
		Style:        p.Style,
		Files:        p.Files,
	}
}

// Prepared is the resolved, rendered, and fit-checked prompt shared between
// preview and card execution.
type Prepared struct {
	Kind           string
	Label          string
	Template       string
	TemplateSource string
	Schema         map[string]any
	SchemaText     string
	SchemaSource   string
	Compiled       *JSONSchema
	Rendered       RenderedTemplate
	Messages       []api.Message
	Prompt         string
	PromptTokens   int
	Blocks         []PreviewBlock
	ContextSize    int
	OutputCap      int
	ConnectionID   string
	Snapshot       provider.ConnectionSnapshot
}

// PreviewBlock is one rendered message block with its token count.
type PreviewBlock struct {
	Name   string `json:"name"`
	Role   string `json:"role"`
	Text   string `json:"text"`
	Tokens int    `json:"tokens"`
}

// Preview is the synchronous render + fit result (no provider call, no writes).
type Preview struct {
	Kind           string         `json:"kind"`
	Prompt         string         `json:"prompt"`
	PromptTokens   int            `json:"prompt_tokens"`
	ContextSize    int            `json:"context_size"`
	OutputCap      int            `json:"output_cap"`
	Fits           bool           `json:"fits"`
	Reason         string         `json:"reason,omitempty"`
	Blocks         []PreviewBlock `json:"blocks"`
	TemplateSource string         `json:"template_source"`
	SchemaSource   string         `json:"schema_source"`
	ConnectionID   string         `json:"connection_id"`
}

// OverrideState reports which profile overrides are active for one kind.
type OverrideState struct {
	Template bool `json:"template"`
	Schema   bool `json:"schema"`
}

// ScopeInfo is the catalog entry for one effective guided kind.
type ScopeInfo struct {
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
	Research         bool     `json:"research,omitempty"`
	Styles           []string `json:"styles,omitempty"`
}

// ShippedPrompt is what a kind uses without any override.
type ShippedPrompt struct {
	Template string         `json:"template"`
	Schema   map[string]any `json:"schema"`
}

// Catalog is the effective guided kind/template/schema catalog.
type Catalog struct {
	Scopes           []ScopeInfo               `json:"scopes"`
	Templates        map[string]string         `json:"templates"`
	Schemas          map[string]map[string]any `json:"schemas"`
	Shipped          map[string]ShippedPrompt  `json:"shipped"`
	ProfileOverrides map[string]OverrideState  `json:"overrides"`
	ConnectionID     string                    `json:"connection_id,omitempty"`
	CatalogVersion   string                    `json:"catalog_version"`
	// WebSearchProtocols are the API protocols whose provider can search.
	WebSearchProtocols []string `json:"web_search_protocols"`
}

func (m *Manager) profileValues(ctx context.Context) (map[string]any, error) {
	if m == nil || m.opts.Profile == nil {
		return nil, apperr.NotConfigured("guided profile config is not configured")
	}
	if ctx == nil {
		ctx = context.Background()
	}
	snap, err := m.opts.Profile.Get(ctx)
	if err != nil {
		return nil, err
	}
	return defaults.MergeValues(m.opts.Defines.ProfileValues(), snap.Values), nil
}

func (m *Manager) entry(kind string) (*kindEntry, error) {
	trimmed := strings.TrimSpace(kind)
	if entry, ok := m.registry.get(trimmed); ok {
		return entry, nil
	}
	return nil, apperr.Validation("invalid guided kind", fmt.Sprintf("kind must be one of: %s", strings.Join(m.registry.order, ", ")))
}

func profileText(values map[string]any, path string) (string, bool) {
	raw, ok := config.GetPath(values, path)
	if !ok || raw == nil {
		return "", false
	}
	value, ok := raw.(string)
	if !ok {
		return "", false
	}
	if strings.TrimSpace(value) == "" {
		return "", false
	}
	return value, true
}

type effectivePrompt struct {
	template       string
	templateSource string
	parsed         *Template
	schema         map[string]any
	schemaText     string
	schemaSource   string
	compiled       *JSONSchema
}

func (m *Manager) resolvePrompt(entry *kindEntry, values map[string]any, req Request) (effectivePrompt, error) {
	kind := entry.spec.Kind
	out := effectivePrompt{
		template:       entry.spec.ShippedTemplate,
		templateSource: "shipped",
		parsed:         entry.template,
		schema:         entry.spec.ShippedSchema,
		schemaText:     entry.schemaText,
		schemaSource:   "shipped",
		compiled:       entry.schema,
	}
	if value, ok := profileText(values, "guided."+kind+".template"); ok {
		tpl, err := ParseTemplate(value)
		if err != nil {
			return effectivePrompt{}, apperr.Validation("invalid guided template", "profile override: "+err.Error())
		}
		if err := tpl.ValidateAllowed(entry.allowed); err != nil {
			return effectivePrompt{}, apperr.Validation("invalid guided template", "profile override: "+err.Error())
		}
		out.template = value
		out.templateSource = "profile"
		out.parsed = tpl
	}
	if strings.TrimSpace(req.Template) != "" {
		value := req.Template
		tpl, err := ParseTemplate(value)
		if err != nil {
			return effectivePrompt{}, apperr.Validation("invalid guided template", "request override: "+err.Error())
		}
		if err := tpl.ValidateAllowed(entry.allowed); err != nil {
			return effectivePrompt{}, apperr.Validation("invalid guided template", "request override: "+err.Error())
		}
		out.template = value
		out.templateSource = "request"
		out.parsed = tpl
	}
	if value, ok := profileText(values, "guided."+kind+".schema"); ok {
		compiled, raw, err := ParseSchemaText(value)
		if err != nil {
			return effectivePrompt{}, apperr.Validation("invalid guided schema", "profile override: "+err.Error())
		}
		text, err := CanonicalSchemaText(raw)
		if err != nil {
			return effectivePrompt{}, apperr.Internal(err)
		}
		out.schema = raw
		out.schemaText = text
		out.schemaSource = "profile"
		out.compiled = compiled
	}
	if strings.TrimSpace(req.Schema) != "" {
		compiled, raw, err := ParseSchemaText(req.Schema)
		if err != nil {
			return effectivePrompt{}, apperr.Validation("invalid guided schema", "request override: "+err.Error())
		}
		text, err := CanonicalSchemaText(raw)
		if err != nil {
			return effectivePrompt{}, apperr.Internal(err)
		}
		out.schema = raw
		out.schemaText = text
		out.schemaSource = "request"
		out.compiled = compiled
	}
	if strings.TrimSpace(out.template) == "" {
		return effectivePrompt{}, apperr.NotConfigured("guided template is not configured")
	}
	if len(out.schema) == 0 || out.compiled == nil {
		return effectivePrompt{}, apperr.NotConfigured("guided schema is not configured")
	}
	return out, nil
}

// resolveConnection resolves request connection_id -> profile
// guided.connection_id and validates the connection is a configured chat
// connection with a positive context size.
func (m *Manager) resolveConnection(ctx context.Context, requestID string, values map[string]any) (provider.ConnectionSnapshot, error) {
	if m.opts.Providers == nil {
		return provider.ConnectionSnapshot{}, apperr.NotConfigured("guided provider manager is not configured")
	}
	id := strings.TrimSpace(requestID)
	if id == "" {
		if value, ok := profileText(values, "guided.connection_id"); ok {
			id = strings.TrimSpace(value)
		}
	}
	if id == "" {
		return provider.ConnectionSnapshot{}, apperr.NotConfigured("guided connection is not configured")
	}
	if ctx == nil {
		ctx = context.Background()
	}
	snapshot, err := m.opts.Providers.ResolveConnection(ctx, id)
	if err != nil {
		if apperr.Is(err, apperr.CodeNotFound) {
			return provider.ConnectionSnapshot{}, apperr.Validation("invalid guided connection", "connection not found")
		}
		return provider.ConnectionSnapshot{}, err
	}
	if snapshot.Type != "chat" {
		return provider.ConnectionSnapshot{}, apperr.Validation("invalid guided connection", "must reference a chat connection")
	}
	if snapshot.ContextSize <= 0 {
		return provider.ConnectionSnapshot{}, apperr.NotConfigured("guided connection context size is not configured")
	}
	return snapshot, nil
}

// formatContext is the single server-side formatter for optional host-draft
// context; preview and card generation both render through Prepare so the
// identical formatted context feeds both paths.
func formatContext(raw string) string {
	normalized := strings.ReplaceAll(raw, "\r\n", "\n")
	normalized = strings.ReplaceAll(normalized, "\r", "\n")
	return strings.TrimSpace(normalized)
}

// Prepare resolves the effective template/schema/connection, renders the
// prompt, and checks fit with the connection tokenizer and context limits.
func (m *Manager) Prepare(ctx context.Context, req Request) (*Prepared, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	entry, err := m.entry(req.Kind)
	if err != nil {
		return nil, err
	}
	brief := strings.TrimSpace(req.Brief)
	if brief == "" {
		return nil, apperr.Validation("brief is required", "brief")
	}
	values, err := m.profileValues(ctx)
	if err != nil {
		return nil, err
	}
	eff, err := m.resolvePrompt(entry, values, req)
	if err != nil {
		return nil, err
	}
	renderValues := map[string]string{
		VarSchema:  eff.schemaText,
		VarContext: formatContext(req.Context),
	}
	for key, value := range req.Inputs {
		name := strings.ToUpper(strings.TrimSpace(key))
		if !entry.allowed[name] || name == VarSchema || name == VarContext {
			return nil, apperr.Validation("invalid guided input", fmt.Sprintf("unknown template input %q", key))
		}
		renderValues[name] = value
	}
	rendered, err := eff.parsed.Render(renderValues, brief)
	if err != nil {
		return nil, apperr.Validation("invalid guided template", err.Error())
	}
	snapshot, err := m.resolveConnection(ctx, req.ConnectionID, values)
	if err != nil {
		return nil, err
	}
	if err := m.checkResearch(entry.spec, req, snapshot); err != nil {
		return nil, err
	}
	research := researchText(req.Sources)
	style, known := entry.spec.Styles[req.Style]
	if req.Style != "" && !known {
		return nil, apperr.Validation("invalid guided request", fmt.Sprintf("%s has no style %q", entry.spec.Kind, req.Style))
	}
	messages := rendered.Messages()
	// A template of the user's own may lack the tag; the fields still have to
	// reach the model.
	addSchema := !strings.Contains(rendered.Prompt, eff.schemaText)
	if addSchema {
		messages = withSystemNote(messages, "# TARGET OUTPUT FORMAT\n\nReturn only one JSON object that matches this schema:\n\n"+eff.schemaText)
	}
	messages = withResearch(withSystemNote(messages, style.Instruction), research, req.WebSearch)
	if err := m.attachFiles(entry.spec, req.Files, snapshot, messages); err != nil {
		return nil, err
	}
	prompt := rendered.Prompt
	if research != "" || req.WebSearch || known || addSchema {
		parts := make([]string, len(messages))
		for i, msg := range messages {
			parts[i] = msg.Content
		}
		prompt = strings.Join(parts, "\n\n")
	}
	counter := snapshot.Counter
	if counter == nil {
		return nil, apperr.NotConfigured("guided connection tokenizer is not configured")
	}
	blocks := make([]PreviewBlock, 0, len(messages))
	promptTokens := 0
	for i, msg := range messages {
		tokens := counter.Count(msg.Content)
		promptTokens += tokens
		name := msg.Role
		if name == "" {
			name = fmt.Sprintf("message_%d", i)
		}
		blocks = append(blocks, PreviewBlock{Name: name, Role: msg.Role, Text: msg.Content, Tokens: tokens})
	}
	outputCap := outputCapFromOptions(snapshot.Options)
	contextSize := snapshot.UsableContext()
	if promptTokens > contextSize {
		return nil, fitError(promptTokens, outputCap, contextSize)
	}
	return &Prepared{
		Kind:           entry.spec.Kind,
		Label:          entry.spec.Label,
		Template:       eff.template,
		TemplateSource: eff.templateSource,
		Schema:         eff.schema,
		SchemaText:     eff.schemaText,
		SchemaSource:   eff.schemaSource,
		Compiled:       eff.compiled,
		Rendered:       rendered,
		Messages:       messages,
		Prompt:         prompt,
		PromptTokens:   promptTokens,
		Blocks:         blocks,
		ContextSize:    contextSize,
		OutputCap:      outputCap,
		ConnectionID:   snapshot.ID,
		Snapshot:       snapshot,
	}, nil
}

func outputCapFromOptions(options map[string]any) int {
	if options == nil {
		return 0
	}
	raw, ok := options["max_tokens"]
	if !ok {
		return 0
	}
	value, ok := jsonschema.NumericValue(raw)
	if !ok || value <= 0 {
		return 0
	}
	return int(value)
}

func fitError(promptTokens, outputCap, contextSize int) error {
	msg := fmt.Sprintf("guided prompt does not fit: prompt tokens %d exceed context size %d", promptTokens, contextSize)
	return apperr.New(apperr.CodeValidation, msg, map[string]any{
		"prompt_tokens": promptTokens,
		"output_cap":    outputCap,
		"context_size":  contextSize,
	})
}

// Preview renders the effective prompt and checks fit without calling a
// provider, creating action records, or mutating any state.
func (m *Manager) Preview(ctx context.Context, req Request) (Preview, error) {
	prepared, err := m.Prepare(ctx, req)
	if err != nil {
		return Preview{}, err
	}
	return Preview{
		Kind:           prepared.Kind,
		Prompt:         prepared.Prompt,
		PromptTokens:   prepared.PromptTokens,
		ContextSize:    prepared.ContextSize,
		OutputCap:      prepared.OutputCap,
		Fits:           true,
		Blocks:         prepared.Blocks,
		TemplateSource: prepared.TemplateSource,
		SchemaSource:   prepared.SchemaSource,
		ConnectionID:   prepared.ConnectionID,
	}, nil
}

// Catalog returns effective kinds with template/schema source info; it makes
// no provider call and mutates nothing.
func (m *Manager) Catalog(ctx context.Context) (Catalog, error) {
	values, err := m.profileValues(ctx)
	if err != nil {
		return Catalog{}, err
	}
	out := Catalog{
		Templates:        map[string]string{},
		Schemas:          map[string]map[string]any{},
		Shipped:          map[string]ShippedPrompt{},
		ProfileOverrides: map[string]OverrideState{},
	}
	if value, ok := profileText(values, "guided.connection_id"); ok {
		out.ConnectionID = strings.TrimSpace(value)
	}
	if m.opts.Providers != nil {
		out.WebSearchProtocols = m.opts.Providers.WebSearchProtocols()
	}
	versions := map[string]bool{}
	for _, entry := range m.registry.kinds() {
		kind := entry.spec.Kind
		eff, err := m.resolvePrompt(entry, values, Request{})
		if err != nil {
			return Catalog{}, err
		}
		_, profileTemplate := profileText(values, "guided."+kind+".template")
		_, profileSchema := profileText(values, "guided."+kind+".schema")
		out.Scopes = append(out.Scopes, ScopeInfo{
			Kind:             kind,
			Label:            entry.spec.Label,
			Description:      entry.spec.Description,
			NextKinds:        append([]string(nil), entry.spec.NextKinds...),
			TemplateSource:   eff.templateSource,
			SchemaSource:     eff.schemaSource,
			RequestOverrides: true,
			ConnectionNeeded: out.ConnectionID == "",
			ProfileTemplate:  profileTemplate,
			ProfileSchema:    profileSchema,
			ShippedVersion:   entry.version,
			Research:         entry.spec.Research,
			Styles:           slices.Sorted(maps.Keys(entry.spec.Styles)),
		})
		out.Templates[kind] = eff.template
		out.Schemas[kind] = eff.schema
		out.Shipped[kind] = ShippedPrompt{Template: entry.spec.ShippedTemplate, Schema: entry.spec.ShippedSchema}
		out.ProfileOverrides[kind] = OverrideState{Template: profileTemplate, Schema: profileSchema}
		if entry.version != "" {
			versions[entry.version] = true
		}
	}
	versionList := make([]string, 0, len(versions))
	for version := range versions {
		versionList = append(versionList, version)
	}
	sort.Strings(versionList)
	out.CatalogVersion = strings.Join(versionList, ",")
	return out, nil
}

// decodeCardPayloadMap is the single card payload shape owner: it encodes the
// canonical action payload map and strictly decodes cardPayload (unknown fields
// and trailing data fail).
func decodeCardPayloadMap(payload map[string]any) (cardPayload, error) {
	data, err := json.Marshal(payload)
	if err != nil {
		return cardPayload{}, apperr.Internal(fmt.Errorf("guided: encode action payload: %w", err))
	}
	return decodeCardPayloadBytes(data)
}

func decodeCardPayloadBytes(data []byte) (cardPayload, error) {
	var p cardPayload
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&p); err != nil {
		return cardPayload{}, apperr.Validation("invalid action payload", err.Error())
	}
	var extra any
	if err := dec.Decode(&extra); err != io.EOF {
		return cardPayload{}, apperr.Validation("invalid action payload", "unexpected trailing data")
	}
	return p, nil
}

// ValidateAction implements the space-composed generation admission validator
// for guided card actions: strict payload decode, registry kind membership,
// template/schema resolution/precedence, connection resolution, and fit check.
// Non-card or non-guided actions are ignored. No provider call or mutation.
func (m *Manager) ValidateAction(ctx context.Context, ownerKind generation.OwnerKind, typ string, payload map[string]any) error {
	if ownerKind != generation.OwnerGuided || typ != "card" {
		return nil
	}
	if m == nil {
		return apperr.Internal(errors.New("guided: manager is nil"))
	}
	p, err := decodeCardPayloadMap(payload)
	if err != nil {
		return err
	}
	return m.preflightCardPayload(ctx, p)
}

// PreflightCard validates a guided card action payload before any action
// record or job is created: strict payload decode, template/schema
// resolution, render, connection resolution, and fit check. It makes no
// provider call and no writes.
func (m *Manager) PreflightCard(ctx context.Context, payload json.RawMessage) error {
	trimmed := bytes.TrimSpace(payload)
	if len(trimmed) == 0 {
		return apperr.Validation("invalid action payload", "payload is required")
	}
	if trimmed[0] != '{' {
		return apperr.Validation("invalid action payload", "payload must be a JSON object")
	}
	p, err := decodeCardPayloadBytes(trimmed)
	if err != nil {
		return err
	}
	return m.preflightCardPayload(ctx, p)
}

func (m *Manager) preflightCardPayload(ctx context.Context, p cardPayload) error {
	if _, ok := m.registry.get(p.Kind); !ok {
		return apperr.Validation("invalid action payload", fmt.Sprintf("kind must be one of: %s", strings.Join(m.registry.order, ", ")))
	}
	if strings.TrimSpace(p.Brief) == "" {
		return apperr.Validation("invalid action payload", "brief is required")
	}
	_, err := m.Prepare(ctx, p.request())
	return err
}

// ValidateProfileOverrides validates non-empty profile guided.<kind>.template
// and guided.<kind>.schema overrides for every registered kind (including
// kinds registered after startup) using that kind's allowed template inputs
// and the shared strict schema grammar. Absent and blank values are ignored.
func (m *Manager) ValidateProfileOverrides(ctx context.Context, values map[string]any) error {
	if m == nil || m.registry == nil {
		return nil
	}
	for _, entry := range m.registry.kinds() {
		kind := entry.spec.Kind
		templatePath := "guided." + kind + ".template"
		if value, ok := profileText(values, templatePath); ok {
			tpl, err := ParseTemplate(value)
			if err != nil {
				return apperr.Validation("invalid profile config", templatePath+": "+err.Error())
			}
			if err := tpl.ValidateAllowed(entry.allowed); err != nil {
				return apperr.Validation("invalid profile config", templatePath+": "+err.Error())
			}
		}
		schemaPath := "guided." + kind + ".schema"
		if value, ok := profileText(values, schemaPath); ok {
			if _, _, err := ParseSchemaText(value); err != nil {
				return apperr.Validation("invalid profile config", schemaPath+": "+err.Error())
			}
		}
	}
	return nil
}

// ConnectionHint resolves the provider connection identity/pool metadata for
// a stored guided card payload (request connection_id -> profile
// guided.connection_id) for scheduler admission. It performs read-only
// resolution and no provider call.
func (m *Manager) ConnectionHint(ctx context.Context, ownerKind generation.OwnerKind, typ string, payload map[string]any) (generation.AdmissionHint, error) {
	if m == nil || ownerKind != generation.OwnerGuided || typ != "card" {
		return generation.AdmissionHint{}, nil
	}
	p, err := decodeCardPayloadMap(payload)
	if err != nil {
		return generation.AdmissionHint{}, err
	}
	values, err := m.profileValues(ctx)
	if err != nil {
		return generation.AdmissionHint{}, err
	}
	snapshot, err := m.resolveConnection(ctx, p.ConnectionID, values)
	if err != nil {
		return generation.AdmissionHint{}, err
	}
	return generation.SnapshotHint(snapshot), nil
}
