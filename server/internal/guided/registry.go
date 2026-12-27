package guided

import (
	"encoding/json"
	"fmt"
	"strings"

	"chronicles-decree/server/internal/defaults"
	"chronicles-decree/server/internal/lore"
)

// KindSpec declares one guided scope kind in the registry. New kinds register
// with their template/schema/parser contract and need no pipeline branches.
type KindSpec struct {
	Kind            string
	Label           string
	Description     string
	NextKinds       []string
	AllowedInputs   []string // extra template context variable names supplied by the kind
	ShippedTemplate string
	ShippedSchema   map[string]any
	Styles          map[string]defaults.GuidedStyle // chat types it can be written for
	Research        bool                            // takes source texts and the provider's web search
	Files           bool                            // takes PDF pages sent as they are
	Validate        func(artifact map[string]any) []FieldError
}

// KindInfo is the resolved catalog-facing view of a registered kind.
type KindInfo struct {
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
}

type kindEntry struct {
	spec       KindSpec
	version    string
	template   *Template
	schema     *JSONSchema
	schemaText string
	allowed    map[string]bool
}

// Registry holds registered guided scope kinds in registration order.
type Registry struct {
	entries map[string]*kindEntry
	order   []string
}

func NewRegistry() *Registry {
	return &Registry{entries: map[string]*kindEntry{}}
}

// Register validates and stores one kind. The kind name, template grammar, and
// shipped schema must all be valid; duplicates fail.
func (r *Registry) Register(spec KindSpec) error {
	kind := strings.TrimSpace(spec.Kind)
	if !IsIdentifier(kind) || strings.ToLower(kind) != kind {
		return fmt.Errorf("kind must be a non-empty lowercase identifier, got %q", spec.Kind)
	}
	if _, exists := r.entries[kind]; exists {
		return fmt.Errorf("guided kind %q is already registered", kind)
	}
	if strings.TrimSpace(spec.ShippedTemplate) == "" {
		return fmt.Errorf("kind %q: shipped template is empty", kind)
	}
	tpl, err := ParseTemplate(spec.ShippedTemplate)
	if err != nil {
		return fmt.Errorf("kind %q: invalid shipped template: %v", kind, err)
	}
	if len(spec.ShippedSchema) == 0 {
		return fmt.Errorf("kind %q: shipped schema is empty", kind)
	}
	schema, err := ParseSchema(spec.ShippedSchema)
	if err != nil {
		return fmt.Errorf("kind %q: invalid shipped schema: %v", kind, err)
	}
	allowed := map[string]bool{VarSchema: true, VarContext: true}
	for _, input := range spec.AllowedInputs {
		name := strings.ToUpper(strings.TrimSpace(input))
		if !IsIdentifier(name) {
			return fmt.Errorf("kind %q: invalid allowed input %q", kind, input)
		}
		allowed[name] = true
	}
	if err := tpl.ValidateAllowed(allowed); err != nil {
		return fmt.Errorf("kind %q: invalid shipped template: %v", kind, err)
	}
	schemaText, err := CanonicalSchemaText(spec.ShippedSchema)
	if err != nil {
		return fmt.Errorf("kind %q: %v", kind, err)
	}
	spec.Kind = kind
	r.entries[kind] = &kindEntry{
		spec:       spec,
		template:   tpl,
		schema:     schema,
		schemaText: schemaText,
		allowed:    allowed,
	}
	r.order = append(r.order, kind)
	return nil
}

func (r *Registry) get(kind string) (*kindEntry, bool) {
	entry, ok := r.entries[kind]
	return entry, ok
}

func (r *Registry) kinds() []*kindEntry {
	out := make([]*kindEntry, 0, len(r.order))
	for _, kind := range r.order {
		out = append(out, r.entries[kind])
	}
	return out
}

// ValidateTemplateOverride validates a non-empty template override against the
// template grammar and allowed context variable names (SCHEMA, CONTEXT, plus
// kind-specific inputs). Used by profile override validation and request
// resolution tests.
func ValidateTemplateOverride(text string, allowedInputs ...string) error {
	tpl, err := ParseTemplate(text)
	if err != nil {
		return err
	}
	allowed := map[string]bool{VarSchema: true, VarContext: true}
	for _, input := range allowedInputs {
		name := strings.ToUpper(strings.TrimSpace(input))
		if name != "" {
			allowed[name] = true
		}
	}
	return tpl.ValidateAllowed(allowed)
}

// ValidateSchemaOverride validates a non-empty strict JSON schema override
// string.
func ValidateSchemaOverride(text string) error {
	_, _, err := ParseSchemaText(text)
	return err
}

// BuiltinKindSpecs returns the built-in kind metadata and parsers (without
// shipped templates/schemas, which come from defaults defines) for tooling
// snapshots; callers must not mutate the returned slice entries' slices.
func BuiltinKindSpecs() []KindSpec { return builtinKindSpecs() }

// builtinKindSpecs returns the closed kind metadata and parsers. Shipped
// templates/schemas are filled from defaults defines at manager construction.
func builtinKindSpecs() []KindSpec {
	return []KindSpec{
		{
			Kind:        "universe",
			Label:       "Universe",
			Description: "Generate one universe card from a short brief",
			NextKinds:   []string{"scenario", "lorebook", "character"},
			Validate:    validateUniverseArtifact,
		},
		{
			Kind:        "scenario",
			Label:       "Scenario",
			Description: "Generate one scenario overlay for an existing universe",
			NextKinds:   []string{"greeting"},
			Validate:    validateScenarioArtifact,
		},
		{
			Kind:        "greeting",
			Label:       "Greeting",
			Description: "Generate opening greetings for a scenario",
			Validate:    validateGreetingArtifact,
		},
		{
			Kind:        "character",
			Label:       "Character",
			Description: "Generate one reusable character sheet",
			Validate:    validateCharacterArtifact,
		},
		{
			Kind:        "lorebook",
			Label:       "Lorebook",
			Description: "Generate lorebook entries for a world or subject",
			Research:    true,
			Validate:    validateLorebookArtifact,
		},
		{
			Kind:        "lore_entry",
			Label:       "Lore entry",
			Description: "Generate one entry for an open lorebook",
			Research:    true,
			Validate:    func(a map[string]any) []FieldError { return validateLoreEntry("", a, map[string]bool{}) },
		},
		{
			Kind:        "document",
			Label:       "Document",
			Description: "Take lorebook entries from one part of a document",
			Research:    true,
			Files:       true,
			Validate:    validateDocumentArtifact,
		},
	}
}

func validateUniverseArtifact(a map[string]any) []FieldError {
	var errs []FieldError
	requireNonBlank(&errs, a, "name")
	requireNonBlank(&errs, a, "created_by")
	requireNonBlank(&errs, a, "version")
	validateTags(&errs, a)
	seen := map[string]string{}
	validateInstructionSets(&errs, a, "instructions", 2, 3, seen)
	validateInstructionSets(&errs, a, "post_instructions", 1, 1, seen)
	return errs
}

func validateScenarioArtifact(a map[string]any) []FieldError {
	var errs []FieldError
	requireNonBlank(&errs, a, "name")
	requireNonBlank(&errs, a, "instruction")
	return errs
}

func validateGreetingArtifact(a map[string]any) []FieldError {
	var errs []FieldError
	list, ok := a["greetings"].([]any)
	if !ok {
		return append(errs, FieldError{Path: "greetings", Message: "expected array"})
	}
	if len(list) == 0 {
		return append(errs, FieldError{Path: "greetings", Message: "at least one greeting is required"})
	}
	for i, item := range list {
		text, ok := item.(string)
		if !ok || strings.TrimSpace(text) == "" {
			errs = append(errs, FieldError{Path: fmt.Sprintf("greetings[%d]", i), Message: "greeting must be a non-empty string"})
		}
	}
	return errs
}

func validateCharacterArtifact(a map[string]any) []FieldError {
	var errs []FieldError
	requireNonBlank(&errs, a, "name")
	validateTags(&errs, a)
	desc, ok := a["description"].(map[string]any)
	if !ok {
		errs = append(errs, FieldError{Path: "description", Message: "expected object"})
	} else if content, ok := desc["content"].(string); !ok || strings.TrimSpace(content) == "" {
		errs = append(errs, FieldError{Path: "description.content", Message: "must not be blank"})
	}
	return errs
}

// validateLorebookArtifact checks each entry the way saving the book would, so
// an accepted artifact can be saved as it is.
func validateLorebookArtifact(a map[string]any) []FieldError {
	var errs []FieldError
	requireNonBlank(&errs, a, "name")
	validateTags(&errs, a)
	entries, _ := a["entries"].([]any)
	if len(entries) == 0 {
		return append(errs, FieldError{Path: "entries", Message: "at least one entry is required"})
	}
	seen := map[string]bool{}
	for i, item := range entries {
		entry, _ := item.(map[string]any)
		errs = append(errs, validateLoreEntry(fmt.Sprintf("entries[%d].", i), entry, seen)...)
	}
	return errs
}

// validateDocumentArtifact checks the entries of one document part. A part may
// hold nothing, and a repeated key is left to the app, which joins the entries
// of all parts.
func validateDocumentArtifact(a map[string]any) []FieldError {
	entries, ok := a["entries"].([]any)
	if !ok {
		return []FieldError{{Path: "entries", Message: "expected array"}}
	}
	var errs []FieldError
	for i, item := range entries {
		entry, _ := item.(map[string]any)
		errs = append(errs, validateLoreEntry(fmt.Sprintf("entries[%d].", i), entry, map[string]bool{})...)
	}
	return errs
}

// validateLoreEntry checks one entry the way saving it would; seen holds the
// folded keys before it and gains this one.
func validateLoreEntry(path string, entry map[string]any, seen map[string]bool) []FieldError {
	var errs []FieldError
	key, _ := entry["key"].(string)
	key = strings.TrimSpace(key)
	folded := strings.ToLower(key)
	if key == "" {
		errs = append(errs, FieldError{Path: path + "key", Message: "must not be blank"})
	} else if seen[folded] {
		errs = append(errs, FieldError{Path: path + "key", Message: fmt.Sprintf("duplicate key %q", key)})
	}
	seen[folded] = true
	raw, err := json.Marshal(entry["spec"])
	if err == nil {
		_, err = lore.NormalizeSpecJSON(key, raw)
	}
	if err != nil {
		errs = append(errs, FieldError{Path: path + "spec", Message: err.Error()})
	}
	return errs
}

func validateTags(errs *[]FieldError, a map[string]any) {
	raw, ok := a["tags"].([]any)
	if !ok {
		*errs = append(*errs, FieldError{Path: "tags", Message: "expected array"})
		return
	}
	if len(raw) < 3 || len(raw) > 6 {
		*errs = append(*errs, FieldError{Path: "tags", Message: "must contain 3 to 6 tags"})
	}
	for i, item := range raw {
		tag, ok := item.(string)
		if !ok || strings.TrimSpace(tag) == "" {
			*errs = append(*errs, FieldError{Path: fmt.Sprintf("tags[%d]", i), Message: "tag must be a non-empty string"})
			continue
		}
		if strings.ToLower(tag) != tag {
			*errs = append(*errs, FieldError{Path: fmt.Sprintf("tags[%d]", i), Message: "tag must be lowercase"})
		}
	}
}

func validateInstructionSets(errs *[]FieldError, a map[string]any, key string, minCount, maxCount int, seen map[string]string) {
	raw, ok := a[key].([]any)
	if !ok {
		*errs = append(*errs, FieldError{Path: key, Message: "expected array"})
		return
	}
	if len(raw) < minCount || len(raw) > maxCount {
		*errs = append(*errs, FieldError{Path: key, Message: fmt.Sprintf("must contain %d to %d items", minCount, maxCount)})
	}
	for i, item := range raw {
		path := fmt.Sprintf("%s[%d]", key, i)
		entry, ok := item.(map[string]any)
		if !ok {
			*errs = append(*errs, FieldError{Path: path, Message: "expected object"})
			continue
		}
		name, _ := entry["name"].(string)
		trimmed := strings.TrimSpace(name)
		switch {
		case trimmed == "":
			*errs = append(*errs, FieldError{Path: path + ".name", Message: "must not be blank"})
		case !isLowerSnake(trimmed):
			*errs = append(*errs, FieldError{Path: path + ".name", Message: "must be lower_snake_case"})
		default:
			if prev, dup := seen[trimmed]; dup {
				*errs = append(*errs, FieldError{Path: path + ".name", Message: fmt.Sprintf("duplicate name %q (already used by %s)", trimmed, prev)})
			} else {
				seen[trimmed] = path
			}
		}
		if text, ok := entry["instructions"].(string); !ok || strings.TrimSpace(text) == "" {
			*errs = append(*errs, FieldError{Path: path + ".instructions", Message: "must not be blank"})
		}
	}
}

func requireNonBlank(errs *[]FieldError, a map[string]any, key string) {
	value, ok := a[key].(string)
	if !ok || strings.TrimSpace(value) == "" {
		*errs = append(*errs, FieldError{Path: key, Message: "must not be blank"})
	}
}

func isLowerSnake(value string) bool {
	if value == "" {
		return false
	}
	for i, r := range value {
		switch {
		case r >= 'a' && r <= 'z':
		case r >= '0' && r <= '9', r == '_':
			if i == 0 {
				return false
			}
		default:
			return false
		}
	}
	return true
}
