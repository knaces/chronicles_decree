// Package defaults owns shipped JSONC config catalogs, strict schema
// validation, the optional defines loader, and seed-unit derivation.
package defaults

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"unicode"

	"chronicles-decree/server/internal/cachekeep"
	"chronicles-decree/server/internal/guided/grammar"
	"chronicles-decree/server/internal/identity"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/promptbook"
	"chronicles-decree/server/internal/promptscope"
	vals "chronicles-decree/server/internal/values"
)

// Catalog is one validated shipped config catalog.
type Catalog struct {
	ID      string         `json:"id"`
	Version string         `json:"version"`
	Scope   string         `json:"scope"`
	Source  string         `json:"source"`
	Schema  Schema         `json:"schema"`
	Values  map[string]any `json:"values"`
}

// Unit is one seed unit derived from a profile or scroll catalog section.
type Unit struct {
	ID      string         `json:"id"`
	Version string         `json:"version"`
	Values  map[string]any `json:"values"`
	Schema  Schema         `json:"schema"`
}

// Define is one file under the defaults defines/ directory. JSONC files carry parsed JSON;
// other files carry raw text.
type Define struct {
	Path   string         `json:"path"`
	Format string         `json:"format"`
	JSON   map[string]any `json:"json,omitempty"`
	Text   string         `json:"text,omitempty"`
}

// PromptbookSeed is one shipped promptbook preset entry from
// defines/promptbook.jsonc.
type PromptbookSeed struct {
	ID        string   `json:"id"`
	Name      string   `json:"name"`
	Text      string   `json:"text"`
	Placement string   `json:"placement"`
	Scope     []string `json:"scope"`
	CreatedBy string   `json:"created_by"`
	Version   string   `json:"version"`
}

// QuickReplySeed is one shipped quick reply from defines/quick_replies.jsonc.
type QuickReplySeed struct {
	ID        string   `json:"id"`
	Name      string   `json:"name"`
	Text      string   `json:"text"`
	Scope     []string `json:"scope"`
	CreatedBy string   `json:"created_by"`
	Version   string   `json:"version"`
}

// QuickReplies is defines/quick_replies.jsonc: what a new profile has above the
// message box, in this order.
type QuickReplies struct {
	Version string           `json:"version"`
	Entries []QuickReplySeed `json:"entries"`
}

// GuidedDefine is one shipped guided template/schema definition from
// defines/guided_<kind>.jsonc.
type GuidedDefine struct {
	Kind     string         `json:"kind"`
	Version  string         `json:"version"`
	Template string         `json:"template"`
	Schema   map[string]any `json:"schema"`
	// Styles are the chat types the result can be written for, by type.
	Styles map[string]GuidedStyle `json:"styles,omitempty"`
}

// GuidedStyle is what a guided request adds for one chat type.
type GuidedStyle struct {
	Tag         string `json:"tag"`         // given to the finished card
	Instruction string `json:"instruction"` // end of the system message
}

// Manager holds loaded and validated shipped content.
type Manager struct {
	dir               string
	catalogs          []Catalog
	byID              map[string]int
	cacheCatalog      *cachekeep.Catalog
	defines           []Define
	promptbookVersion string
	promptbookSeeds   []PromptbookSeed
	quickReplies      QuickReplies
	guidedDefines     []GuidedDefine
}

type catalogSpec struct {
	id    string
	scope string
	rel   string
}

var catalogSpecs = []catalogSpec{
	{id: "app", scope: "application", rel: "configs/app.jsonc"},
	{id: "profile", scope: "profile", rel: "configs/profile.jsonc"},
	{id: "scroll", scope: "profile", rel: "configs/scroll.jsonc"},
	{id: "cache", scope: "reference", rel: "configs/cache.jsonc"},
}

var catalogKeys = map[string]bool{
	"id":      true,
	"version": true,
	"scope":   true,
	"schema":  true,
	"values":  true,
}

// Load loads and strictly validates the shipped defaults directory.
// The directory and configs/{app,profile,scroll,cache}.jsonc are required.
func Load(dir string) (*Manager, error) {
	absDir, err := filepath.Abs(dir)
	if err != nil {
		return nil, fmt.Errorf("defaults: resolve directory %q: %w", dir, err)
	}
	info, err := os.Stat(absDir)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, fmt.Errorf("defaults: directory %q does not exist", dir)
		}
		return nil, fmt.Errorf("defaults: directory %q: %w", dir, err)
	}
	if !info.IsDir() {
		return nil, fmt.Errorf("defaults: %q is not a directory", dir)
	}
	m := &Manager{dir: absDir, byID: make(map[string]int)}
	for _, spec := range catalogSpecs {
		fullPath := filepath.Join(absDir, filepath.FromSlash(spec.rel))
		data, err := os.ReadFile(fullPath)
		if err != nil {
			if os.IsNotExist(err) {
				return nil, fmt.Errorf("defaults: missing required catalog %s", spec.rel)
			}
			return nil, fmt.Errorf("defaults: read %s: %w", spec.rel, err)
		}
		cat, err := loadCatalog(data, spec, spec.rel)
		if err != nil {
			return nil, err
		}
		m.byID[cat.ID] = len(m.catalogs)
		m.catalogs = append(m.catalogs, cat)
		if spec.id == "cache" {
			parsed, err := cachekeepCatalogFromValues(cat.Values)
			if err != nil {
				return nil, fmt.Errorf("defaults: %s: %w", spec.rel, err)
			}
			m.cacheCatalog = &parsed
		}
	}
	if err := m.loadDefines(); err != nil {
		return nil, err
	}
	return m, nil
}

func loadCatalog(data []byte, spec catalogSpec, rel string) (Catalog, error) {
	parsed, err := ParseJSONC(data)
	if err != nil {
		return Catalog{}, fmt.Errorf("%s: %w", rel, err)
	}
	root, ok := parsed.(map[string]any)
	if !ok {
		return Catalog{}, fmt.Errorf("%s: catalog root must be an object, got %s", rel, typeName(parsed))
	}
	for _, k := range sortedKeys(root) {
		if !catalogKeys[k] {
			return Catalog{}, fmt.Errorf("%s: %s: unknown catalog key", rel, k)
		}
	}
	for _, key := range []string{"id", "version", "scope", "schema", "values"} {
		if _, ok := root[key]; !ok {
			return Catalog{}, fmt.Errorf("%s: %s: missing required catalog key", rel, key)
		}
	}
	id, ok := root["id"].(string)
	if !ok {
		return Catalog{}, fmt.Errorf("%s: id: expected string, got %s", rel, typeName(root["id"]))
	}
	if id != spec.id {
		return Catalog{}, fmt.Errorf("%s: id: expected %q, got %q", rel, spec.id, id)
	}
	version, ok := root["version"].(string)
	if !ok {
		return Catalog{}, fmt.Errorf("%s: version: expected string, got %s", rel, typeName(root["version"]))
	}
	if version == "" {
		return Catalog{}, fmt.Errorf("%s: version: must not be empty", rel)
	}
	scope, ok := root["scope"].(string)
	if !ok {
		return Catalog{}, fmt.Errorf("%s: scope: expected string, got %s", rel, typeName(root["scope"]))
	}
	if scope != spec.scope {
		return Catalog{}, fmt.Errorf("%s: scope: expected %q, got %q", rel, spec.scope, scope)
	}
	schema, err := parseSchema(root["schema"], "schema")
	if err != nil {
		return Catalog{}, fmt.Errorf("%s: %w", rel, err)
	}
	values, ok := root["values"].(map[string]any)
	if !ok {
		return Catalog{}, fmt.Errorf("%s: values: expected object, got %s", rel, typeName(root["values"]))
	}
	if schema.Type != "object" {
		return Catalog{}, fmt.Errorf("%s: schema.type: catalog schema root must be an object schema, got %s", rel, schema.Type)
	}
	if schema.AdditionalProperties {
		return Catalog{}, fmt.Errorf("%s: schema.additionalProperties: catalog root must disallow additional properties", rel)
	}
	switch spec.id {
	case "profile":
		for _, section := range sortedKeys(schema.Properties) {
			if schema.Properties[section].Type != "object" {
				return Catalog{}, fmt.Errorf("%s: %s: seed unit section must be an object schema", rel, joinPath("schema", section))
			}
		}
	case "scroll":
		if len(schema.Properties) != 1 {
			return Catalog{}, fmt.Errorf("%s: schema.properties: scroll catalog must define exactly one top-level section \"scroll\"", rel)
		}
		scrollSchema, ok := schema.Properties["scroll"]
		if !ok {
			return Catalog{}, fmt.Errorf("%s: schema.scroll: scroll catalog must define top-level section \"scroll\"", rel)
		}
		if scrollSchema.Type != "object" {
			return Catalog{}, fmt.Errorf("%s: schema.scroll: scroll section must be an object schema", rel)
		}
		if _, ok := values["scroll"]; !ok {
			return Catalog{}, fmt.Errorf("%s: values.scroll: missing scroll section", rel)
		}
	case "cache":
		// Semantic validation is owned by cachekeep (one owner of the
		// reference profile shape): strict decode + Validate of the values
		// payload. Manager.Load stores the parsed catalog for consumers.
		if _, err := cachekeepCatalogFromValues(values); err != nil {
			return Catalog{}, fmt.Errorf("%s: %w", rel, err)
		}
	}
	if err := validateAt(schema, values, "values"); err != nil {
		return Catalog{}, fmt.Errorf("%s: %w", rel, err)
	}
	return Catalog{
		ID:      id,
		Version: version,
		Scope:   scope,
		Source:  rel,
		Schema:  schema,
		Values:  values,
	}, nil
}

func (m *Manager) loadDefines() error {
	definesDir := filepath.Join(m.dir, "defines")
	info, err := os.Stat(definesDir)
	if err != nil {
		if os.IsNotExist(err) {
			m.defines = []Define{}
			return nil
		}
		return fmt.Errorf("defaults: defines directory: %w", err)
	}
	if !info.IsDir() {
		return fmt.Errorf("defaults: defines path is not a directory")
	}
	var relPaths []string
	err = filepath.WalkDir(definesDir, func(path string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if entry.IsDir() {
			return nil
		}
		rel, err := filepath.Rel(definesDir, path)
		if err != nil {
			return err
		}
		relPaths = append(relPaths, filepath.ToSlash(rel))
		return nil
	})
	if err != nil {
		return fmt.Errorf("defaults: read defines: %w", err)
	}
	sort.Strings(relPaths)
	m.defines = make([]Define, 0, len(relPaths))
	guidedKinds := map[string]bool{}
	for _, rel := range relPaths {
		fullPath := filepath.Join(definesDir, filepath.FromSlash(rel))
		data, err := os.ReadFile(fullPath)
		if err != nil {
			return fmt.Errorf("defaults: read defines/%s: %w", rel, err)
		}
		display := "defines/" + rel
		if strings.EqualFold(filepath.Ext(rel), ".jsonc") {
			parsed, err := ParseJSONC(data)
			if err != nil {
				return fmt.Errorf("%s: %w", display, err)
			}
			obj, ok := parsed.(map[string]any)
			if !ok {
				return fmt.Errorf("%s: top-level value must be an object, got %s", display, typeName(parsed))
			}
			if rel == "promptbook.jsonc" {
				version, seeds, err := validatePromptbookDefine(obj, display)
				if err != nil {
					return err
				}
				m.promptbookVersion = version
				m.promptbookSeeds = seeds
			} else if rel == "quick_replies.jsonc" {
				if m.quickReplies, err = parseQuickReplies(obj, display); err != nil {
					return err
				}
			} else if isGuidedDefinePath(rel) {
				def, err := validateGuidedDefine(obj, display, rel)
				if err != nil {
					return err
				}
				if guidedKinds[def.Kind] {
					return fmt.Errorf("%s: kind: duplicate guided kind %q", display, def.Kind)
				}
				guidedKinds[def.Kind] = true
				m.guidedDefines = append(m.guidedDefines, def)
			}
			m.defines = append(m.defines, Define{Path: rel, Format: "jsonc", JSON: obj})
		} else {
			m.defines = append(m.defines, Define{Path: rel, Format: "text", Text: string(data)})
		}
	}
	return nil
}

func parseQuickReplies(obj map[string]any, display string) (QuickReplies, error) {
	raw, err := json.Marshal(obj)
	if err != nil {
		return QuickReplies{}, fmt.Errorf("%s: %w", display, err)
	}
	var out QuickReplies
	if err := library.DecodeStrictJSON(raw, &out); err != nil {
		return QuickReplies{}, fmt.Errorf("%s: %w", display, err)
	}
	if strings.TrimSpace(out.Version) == "" {
		return QuickReplies{}, fmt.Errorf("%s: version: must not be empty", display)
	}
	seen := map[string]bool{}
	for i, entry := range out.Entries {
		path := fmt.Sprintf("entries[%d]", i)
		if err := promptbook.ValidateSeedID(entry.ID); err != nil {
			return QuickReplies{}, fmt.Errorf("%s: %s: %v", display, joinPath(path, "id"), err)
		}
		if !identity.HasPrefix(entry.Name) {
			return QuickReplies{}, fmt.Errorf("%s: %s: must start with a date code", display, joinPath(path, "name"))
		}
		if strings.TrimSpace(entry.Text) == "" {
			return QuickReplies{}, fmt.Errorf("%s: %s: must not be empty", display, joinPath(path, "text"))
		}
		if entry.Scope, err = promptscope.NormalizeStyles(entry.Scope); err != nil {
			return QuickReplies{}, fmt.Errorf("%s: %s: %v", display, joinPath(path, "scope"), err)
		}
		if entry.Version, err = identity.NormalizeVersion(entry.Version); err != nil {
			return QuickReplies{}, fmt.Errorf("%s: %s: %v", display, joinPath(path, "version"), err)
		}
		for _, key := range []string{"id " + entry.ID, "name " + entry.Name} {
			if seen[key] {
				return QuickReplies{}, fmt.Errorf("%s: %s: duplicate %s", display, path, key)
			}
			seen[key] = true
		}
		out.Entries[i] = entry
	}
	return out, nil
}

var promptbookEntryKeys = map[string]bool{
	"id":         true,
	"name":       true,
	"text":       true,
	"placement":  true,
	"scope":      true,
	"created_by": true,
	"version":    true,
}

const promptbookMaxIDLen = 64

func validatePromptbookDefine(obj map[string]any, display string) (string, []PromptbookSeed, error) {
	for _, k := range sortedKeys(obj) {
		if k != "version" && k != "entries" {
			return "", nil, fmt.Errorf("%s: %s: unknown promptbook key", display, k)
		}
	}
	for _, key := range []string{"version", "entries"} {
		if _, ok := obj[key]; !ok {
			return "", nil, fmt.Errorf("%s: %s: missing required promptbook key", display, key)
		}
	}
	version, ok := obj["version"].(string)
	if !ok {
		return "", nil, fmt.Errorf("%s: version: expected string, got %s", display, typeName(obj["version"]))
	}
	if version == "" {
		return "", nil, fmt.Errorf("%s: version: must not be empty", display)
	}
	entries, ok := obj["entries"].([]any)
	if !ok {
		return "", nil, fmt.Errorf("%s: entries: expected array, got %s", display, typeName(obj["entries"]))
	}
	seeds := make([]PromptbookSeed, 0, len(entries))
	seenIDs := map[string]bool{}
	seenNames := map[string]bool{}
	for i, rawEntry := range entries {
		entryPath := fmt.Sprintf("entries[%d]", i)
		entry, ok := rawEntry.(map[string]any)
		if !ok {
			return "", nil, fmt.Errorf("%s: %s: expected object, got %s", display, entryPath, typeName(rawEntry))
		}
		for _, k := range sortedKeys(entry) {
			if !promptbookEntryKeys[k] {
				return "", nil, fmt.Errorf("%s: %s: unknown promptbook entry key", display, joinPath(entryPath, k))
			}
		}
		required := []string{"id", "name", "text", "placement"}
		values := map[string]string{}
		for _, key := range required {
			raw, exists := entry[key]
			if !exists {
				return "", nil, fmt.Errorf("%s: %s: missing required promptbook entry key", display, joinPath(entryPath, key))
			}
			if str, ok := raw.(string); !ok {
				return "", nil, fmt.Errorf("%s: %s: expected string, got %s", display, joinPath(entryPath, key), typeName(raw))
			} else if strings.TrimSpace(str) == "" {
				return "", nil, fmt.Errorf("%s: %s: must not be empty", display, joinPath(entryPath, key))
			} else {
				values[key] = str
			}
		}
		id, name, text, placement := values["id"], values["name"], values["text"], values["placement"]
		if strings.IndexFunc(id, unicode.IsSpace) >= 0 {
			return "", nil, fmt.Errorf("%s: %s: must not contain whitespace", display, joinPath(entryPath, "id"))
		}
		if len(id) > promptbookMaxIDLen {
			return "", nil, fmt.Errorf("%s: %s: exceeds %d characters", display, joinPath(entryPath, "id"), promptbookMaxIDLen)
		}
		if err := promptbook.ValidateSeedID(id); err != nil {
			return "", nil, fmt.Errorf("%s: %s: %v", display, joinPath(entryPath, "id"), err)
		}
		if placement != "instruction" && placement != "post" {
			return "", nil, fmt.Errorf("%s: %s: must be \"instruction\" or \"post\"", display, joinPath(entryPath, "placement"))
		}
		if seenIDs[id] {
			return "", nil, fmt.Errorf("%s: %s: duplicate id %q", display, joinPath(entryPath, "id"), id)
		}
		if seenNames[name] {
			return "", nil, fmt.Errorf("%s: %s: duplicate name %q", display, joinPath(entryPath, "name"), name)
		}
		seenIDs[id] = true
		seenNames[name] = true
		optional := map[string]string{}
		for _, key := range []string{"created_by", "version"} {
			raw, exists := entry[key]
			if !exists {
				continue
			}
			str, ok := raw.(string)
			if !ok {
				return "", nil, fmt.Errorf("%s: %s: expected string, got %s", display, joinPath(entryPath, key), typeName(raw))
			}
			optional[key] = str
		}
		var scope []string
		if rawScope, exists := entry["scope"]; exists {
			arr, ok := rawScope.([]any)
			if !ok {
				return "", nil, fmt.Errorf("%s: %s: expected array, got %s", display, joinPath(entryPath, "scope"), typeName(rawScope))
			}
			scope = make([]string, 0, len(arr))
			for j, item := range arr {
				str, ok := item.(string)
				if !ok {
					return "", nil, fmt.Errorf("%s: %s: expected string, got %s", display, indexPath(joinPath(entryPath, "scope"), j), typeName(item))
				}
				scope = append(scope, str)
			}
		}
		if _, err := promptscope.NormalizeScope(scope); err != nil {
			return "", nil, fmt.Errorf("%s: %s: %v", display, joinPath(entryPath, "scope"), err)
		}
		if rawVersion, exists := entry["version"]; exists {
			if str, ok := rawVersion.(string); ok {
				if _, err := identity.NormalizeVersion(str); err != nil {
					return "", nil, fmt.Errorf("%s: %s: %v", display, joinPath(entryPath, "version"), err)
				}
			}
		}
		seedInput := promptbook.Input{
			Name:      name,
			Text:      text,
			Placement: placement,
			Scope:     scope,
			CreatedBy: optional["created_by"],
			Version:   optional["version"],
		}
		prepared, err := promptbook.PrepareSeedInput(id, seedInput)
		if err != nil {
			return "", nil, fmt.Errorf("%s: %s: %v", display, entryPath, err)
		}
		seeds = append(seeds, PromptbookSeed{
			ID:        strings.TrimSpace(id),
			Name:      prepared.Name,
			Text:      prepared.Text,
			Placement: prepared.Placement,
			CreatedBy: prepared.CreatedBy,
			Version:   prepared.Version,
			Scope:     prepared.Scope,
		})
	}
	return version, seeds, nil
}

func guidedStyles(raw any) (map[string]GuidedStyle, error) {
	if raw == nil {
		return nil, nil
	}
	data, err := json.Marshal(raw)
	if err != nil {
		return nil, err
	}
	var styles map[string]GuidedStyle
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&styles); err != nil {
		return nil, err
	}
	for name, style := range styles {
		if strings.TrimSpace(style.Tag) == "" || strings.TrimSpace(style.Instruction) == "" {
			return nil, fmt.Errorf("%s: tag and instruction are required", name)
		}
	}
	return styles, nil
}

func isGuidedDefinePath(rel string) bool {
	if !strings.EqualFold(path.Ext(rel), ".jsonc") {
		return false
	}
	return strings.HasPrefix(path.Base(rel), "guided_")
}

func validateGuidedDefine(obj map[string]any, display, rel string) (GuidedDefine, error) {
	base := path.Base(rel)
	kindFromFile := strings.TrimSuffix(strings.TrimPrefix(base, "guided_"), path.Ext(base))
	if kindFromFile == "" {
		return GuidedDefine{}, fmt.Errorf("%s: kind: guided define file name must be guided_<kind>.jsonc", display)
	}
	for _, k := range sortedKeys(obj) {
		switch k {
		case "kind", "version", "template", "schema", "styles":
		default:
			return GuidedDefine{}, fmt.Errorf("%s: %s: unknown guided define key", display, k)
		}
	}
	for _, key := range []string{"kind", "version", "template", "schema"} {
		if _, ok := obj[key]; !ok {
			return GuidedDefine{}, fmt.Errorf("%s: %s: missing required guided define key", display, key)
		}
	}
	kind, ok := obj["kind"].(string)
	if !ok {
		return GuidedDefine{}, fmt.Errorf("%s: kind: expected string, got %s", display, typeName(obj["kind"]))
	}
	if kind == "" {
		return GuidedDefine{}, fmt.Errorf("%s: kind: must not be empty", display)
	}
	if kind != kindFromFile {
		return GuidedDefine{}, fmt.Errorf("%s: kind: %q does not match file name kind %q", display, kind, kindFromFile)
	}
	version, ok := obj["version"].(string)
	if !ok {
		return GuidedDefine{}, fmt.Errorf("%s: version: expected string, got %s", display, typeName(obj["version"]))
	}
	if version == "" {
		return GuidedDefine{}, fmt.Errorf("%s: version: must not be empty", display)
	}
	template, ok := obj["template"].(string)
	if !ok {
		return GuidedDefine{}, fmt.Errorf("%s: template: expected string, got %s", display, typeName(obj["template"]))
	}
	if template == "" {
		return GuidedDefine{}, fmt.Errorf("%s: template: must not be empty", display)
	}
	schema, ok := obj["schema"].(map[string]any)
	if !ok {
		return GuidedDefine{}, fmt.Errorf("%s: schema: expected object, got %s", display, typeName(obj["schema"]))
	}
	if len(schema) == 0 {
		return GuidedDefine{}, fmt.Errorf("%s: schema: must not be empty", display)
	}
	if tpl, err := grammar.ParseTemplate(template); err != nil {
		return GuidedDefine{}, fmt.Errorf("%s: template: %v", display, err)
	} else if err := tpl.ValidateAllowed(map[string]bool{grammar.VarSchema: true, grammar.VarContext: true}); err != nil {
		return GuidedDefine{}, fmt.Errorf("%s: template: %v", display, err)
	}
	if _, err := grammar.ParseSchema(schema); err != nil {
		return GuidedDefine{}, fmt.Errorf("%s: schema: %v", display, err)
	}
	styles, err := guidedStyles(obj["styles"])
	if err != nil {
		return GuidedDefine{}, fmt.Errorf("%s: styles: %v", display, err)
	}
	return GuidedDefine{
		Styles:   styles,
		Kind:     kind,
		Version:  version,
		Template: template,
		Schema:   vals.CloneJSONMap(schema),
	}, nil
}

// Dirs returns the loaded defaults root directory.
func (m *Manager) Dirs() string {
	return m.dir
}

// PromptbookSeeds returns the shipped promptbook preset entries sorted by ID.
func (m *Manager) PromptbookSeeds() []PromptbookSeed {
	out := make([]PromptbookSeed, len(m.promptbookSeeds))
	for i, seed := range m.promptbookSeeds {
		if seed.Scope != nil {
			scope := make([]string, len(seed.Scope))
			copy(scope, seed.Scope)
			seed.Scope = scope
		}
		out[i] = seed
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

// PromptbookVersion returns the shipped promptbook define version, or "" when
// no promptbook define exists.
func (m *Manager) PromptbookVersion() string {
	return m.promptbookVersion
}

// QuickReplies returns the shipped quick replies in button order; the version
// is "" when there is no such define.
func (m *Manager) QuickReplies() QuickReplies {
	return m.quickReplies
}

// GuidedDefines returns shipped guided definitions sorted by kind.
func (m *Manager) GuidedDefines() []GuidedDefine {
	out := make([]GuidedDefine, len(m.guidedDefines))
	for i, def := range m.guidedDefines {
		def.Schema = vals.CloneJSONMap(def.Schema)
		out[i] = def
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Kind < out[j].Kind })
	return out
}

// Catalogs returns all catalogs in deterministic order: app, profile, scroll, cache.
func (m *Manager) Catalogs() []Catalog {
	out := make([]Catalog, len(m.catalogs))
	for i, cat := range m.catalogs {
		cat.Values = vals.CloneJSONMap(cat.Values)
		out[i] = cat
	}
	return out
}

// Catalog returns one catalog by id.
func (m *Manager) Catalog(id string) (Catalog, bool) {
	idx, ok := m.byID[id]
	if !ok {
		return Catalog{}, false
	}
	cat := m.catalogs[idx]
	cat.Values = vals.CloneJSONMap(cat.Values)
	return cat, true
}

// CacheCatalog returns the parsed reference cache behavior catalog
// (cachekeep-validated at load; consumers apply WithDefaults for documented
// defaults). ok=false when the cache catalog is absent.
func (m *Manager) CacheCatalog() (cachekeep.Catalog, bool) {
	if m.cacheCatalog == nil {
		return cachekeep.Catalog{}, false
	}
	return *m.cacheCatalog, true
}

// cachekeepCatalogFromValues re-encodes the cache catalog values payload and
// decodes/validates it through cachekeep (the single owner of the reference
// profile shape; no second Go copy lives in this package).
func cachekeepCatalogFromValues(values map[string]any) (cachekeep.Catalog, error) {
	data, err := json.Marshal(values)
	if err != nil {
		return cachekeep.Catalog{}, fmt.Errorf("values: encode: %w", err)
	}
	parsed, err := cachekeep.ParseCatalog(data)
	if err != nil {
		return cachekeep.Catalog{}, err
	}
	return parsed, nil
}

// Defines returns loaded define files sorted by path; empty when defines/ is absent.
func (m *Manager) Defines() []Define {
	out := make([]Define, len(m.defines))
	for i, def := range m.defines {
		if def.JSON != nil {
			def.JSON = vals.CloneJSONMap(def.JSON)
		}
		out[i] = def
	}
	return out
}

// ProfileUnits returns seed units derived from profile catalog top-level
// sections followed by scroll catalog top-level sections (the scroll unit).
// Unit order within each catalog is deterministic (sorted section id).
func (m *Manager) ProfileUnits() []Unit {
	var units []Unit
	for _, catID := range []string{"profile", "scroll"} {
		cat, ok := m.Catalog(catID)
		if !ok {
			continue
		}
		for _, section := range sortedKeys(cat.Schema.Properties) {
			sectionSchema := cat.Schema.Properties[section]
			if sectionSchema.Type != "object" {
				continue
			}
			raw, ok := cat.Values[section]
			if !ok {
				continue
			}
			sectionValues, ok := raw.(map[string]any)
			if !ok {
				continue
			}
			units = append(units, Unit{
				ID:      section,
				Version: cat.Version,
				Values:  vals.CloneJSONMap(sectionValues),
				Schema:  sectionSchema,
			})
		}
	}
	if units == nil {
		units = []Unit{}
	}
	return units
}

// ProfileSchema returns the combined root schema for user.config: the merged
// top-level properties of the profile and scroll catalogs (additionalProperties false).
func (m *Manager) ProfileSchema() Schema {
	out := Schema{
		Type:                 "object",
		Properties:           map[string]Schema{},
		AdditionalProperties: false,
	}
	for _, catID := range []string{"profile", "scroll"} {
		cat, ok := m.Catalog(catID)
		if !ok {
			continue
		}
		for k, v := range cat.Schema.Properties {
			out.Properties[k] = v
		}
	}
	return out
}

// ProfileValues returns the merged shipped values of the profile and scroll catalogs.
func (m *Manager) ProfileValues() map[string]any {
	out := map[string]any{}
	for _, catID := range []string{"profile", "scroll"} {
		cat, ok := m.Catalog(catID)
		if !ok {
			continue
		}
		out = MergeValues(out, cat.Values)
	}
	return out
}

// MergeValues deep-merges objects (b), replacing arrays/scalars and returning new maps.
func MergeValues(a, b map[string]any) map[string]any {
	out := vals.CloneJSONMap(a)
	for k, v := range b {
		bm, bok := v.(map[string]any)
		if am, aok := out[k].(map[string]any); aok && bok {
			out[k] = MergeValues(am, bm)
			continue
		}
		if bok {
			out[k] = vals.CloneJSONMap(bm)
		} else {
			out[k] = vals.CloneJSONValue(v)
		}
	}
	return out
}

// CatalogHash returns the sha256 hex of sorted unitID@unitVersion lines.
func CatalogHash(units []Unit) string {
	lines := make([]string, 0, len(units))
	for _, u := range units {
		lines = append(lines, u.ID+"@"+u.Version)
	}
	sort.Strings(lines)
	sum := sha256.Sum256([]byte(strings.Join(lines, "\n")))
	return hex.EncodeToString(sum[:])
}

// CatalogHash returns the catalog hash of the manager's profile units plus
// the promptbook and quick reply seed units when their defines are present.
func (m *Manager) CatalogHash() string {
	units := m.ProfileUnits()
	if version := m.PromptbookVersion(); version != "" {
		units = append(units, Unit{ID: "promptbook", Version: version})
	}
	if version := m.quickReplies.Version; version != "" {
		units = append(units, Unit{ID: "quick_replies", Version: version})
	}
	return CatalogHash(units)
}

// LeafHash returns the sha256 hex of the canonical JSON of a shipped leaf
// value after normalizing string line endings and trailing spaces.
func LeafHash(v any) string {
	normalized := normalizeLeafValue(v)
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(normalized); err != nil {
		// Values originate from decoded JSON and are always marshalable.
		panic(fmt.Sprintf("defaults: leaf value marshal: %v", err))
	}
	data := bytes.TrimSuffix(buf.Bytes(), []byte{'\n'})
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func normalizeLeafValue(v any) any {
	switch x := v.(type) {
	case string:
		return normalizeLeafString(x)
	case map[string]any:
		out := make(map[string]any, len(x))
		for k, val := range x {
			out[k] = normalizeLeafValue(val)
		}
		return out
	case []any:
		out := make([]any, len(x))
		for i, val := range x {
			out[i] = normalizeLeafValue(val)
		}
		return out
	default:
		return v
	}
}

func normalizeLeafString(s string) string {
	s = strings.ReplaceAll(s, "\r\n", "\n")
	s = strings.ReplaceAll(s, "\r", "\n")
	lines := strings.Split(s, "\n")
	for i, line := range lines {
		lines[i] = strings.TrimRight(line, " \t")
	}
	return strings.Join(lines, "\n")
}
