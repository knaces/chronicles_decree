package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"unicode/utf8"

	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/defaults"
	"chronicles-decree/server/internal/guided"
	"chronicles-decree/server/internal/identity"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/storage"
	"chronicles-decree/server/internal/universe"
	"chronicles-decree/server/internal/values"
)

type defaultsExport struct {
	Version         int                   `json:"version"`
	GeneratedBy     string                `json:"generated_by"`
	CatalogHash     string                `json:"catalog_hash"`
	Catalogs        []defaults.Catalog    `json:"catalogs"`
	ProfileDataFrom int64                 `json:"profile_data_from"`
	ProfileSchema   defaults.Schema       `json:"profile_schema"`
	ProfileValues   map[string]any        `json:"profile_values"`
	ProfileUnits    []defaults.Unit       `json:"profile_units"`
	Defines         []defaults.Define     `json:"defines"`
	Promptbook      promptbookExport      `json:"promptbook"`
	Guided          guidedExport          `json:"guided"`
	TemplateCatalog templateCatalogExport `json:"templates"`
	Application     map[string]any        `json:"application"`
}

type promptbookExport struct {
	Version string           `json:"version"`
	Seeds   []promptbookSeed `json:"seeds"`
}

type promptbookSeed struct {
	ID        string   `json:"id"`
	Name      string   `json:"name"`
	Text      string   `json:"text"`
	Placement string   `json:"placement"`
	Scope     []string `json:"scope"`
	CreatedBy string   `json:"created_by"`
	Version   string   `json:"version"`
}

type guidedExport struct {
	CatalogVersion string                  `json:"catalog_version"`
	Kinds          []guidedKindExport      `json:"kinds"`
	Definitions    []defaults.GuidedDefine `json:"definitions"`
}

type guidedKindExport struct {
	Kind        string   `json:"kind"`
	Label       string   `json:"label"`
	Description string   `json:"description,omitempty"`
	NextKinds   []string `json:"next_kinds,omitempty"`
	Research    bool     `json:"research,omitempty"`
}

type templateCatalogExport struct {
	Universes  []templateItemExport `json:"universes"`
	Characters []templateItemExport `json:"characters"`
}

type templateItemExport struct {
	Name        string `json:"name"`
	DisplayName string `json:"display_name"`
}

// generateDefaultsJSON emits the machine-readable shipped defaults snapshot
// consumed by the dev mock (ui/nuxtui/scripts), sourced from the same
// defaults.Load validation the server runs at startup.
func generateDefaultsJSON(root string) ([]byte, error) {
	dir := filepath.Join(root, "server", "defaults")
	m, err := defaults.Load(dir)
	if err != nil {
		return nil, fmt.Errorf("defaults snapshot: %w", err)
	}
	defines := m.Defines()
	pbVersion := m.PromptbookVersion()
	pbSeeds := make([]promptbookSeed, 0, len(m.PromptbookSeeds()))
	for _, seed := range m.PromptbookSeeds() {
		pbSeeds = append(pbSeeds, promptbookSeed{
			ID:        seed.ID,
			Name:      seed.Name,
			Text:      seed.Text,
			Placement: seed.Placement,
			Scope:     append([]string{}, seed.Scope...),
			CreatedBy: seed.CreatedBy,
			Version:   seed.Version,
		})
	}
	guidedDefs := m.GuidedDefines()
	guidedKinds := make([]guidedKindExport, 0, len(guided.BuiltinKindSpecs()))
	versions := map[string]bool{}
	for _, spec := range guided.BuiltinKindSpecs() {
		guidedKinds = append(guidedKinds, guidedKindExport{
			Kind:        spec.Kind,
			Label:       spec.Label,
			Description: spec.Description,
			NextKinds:   append([]string{}, spec.NextKinds...),
			Research:    spec.Research,
		})
	}
	for _, def := range guidedDefs {
		if def.Version != "" {
			versions[def.Version] = true
		}
	}
	versionList := make([]string, 0, len(versions))
	for version := range versions {
		versionList = append(versionList, version)
	}
	sort.Strings(versionList)

	universes, err := templateItems(filepath.Join(dir, "universes"), func(raw []byte) (string, error) {
		var in universe.CardInput
		if err := library.DecodeStrictJSON(raw, &in); err != nil {
			return "", err
		}
		return strings.TrimSpace(in.Name), nil
	})
	if err != nil {
		return nil, fmt.Errorf("defaults snapshot universes: %w", err)
	}
	characters, err := templateItems(filepath.Join(dir, "characters"), func(raw []byte) (string, error) {
		var in character.SheetInput
		if err := library.DecodeStrictJSON(raw, &in); err != nil {
			return "", err
		}
		return strings.TrimSpace(in.Name), nil
	})
	if err != nil {
		return nil, fmt.Errorf("defaults snapshot characters: %w", err)
	}

	appValues := map[string]any{}
	if app, ok := m.Catalog("app"); ok {
		appValues = values.CloneJSONMap(app.Values)
	}
	export := defaultsExport{
		Version:         1,
		GeneratedBy:     "server/cmd/docsgen",
		CatalogHash:     m.CatalogHash(),
		Catalogs:        m.Catalogs(),
		ProfileDataFrom: storage.OldestReadable(storage.Profile),
		ProfileSchema:   m.ProfileSchema(),
		ProfileValues:   m.ProfileValues(),
		ProfileUnits:    m.ProfileUnits(),
		Defines:         defines,
		Promptbook:      promptbookExport{Version: pbVersion, Seeds: pbSeeds},
		Guided: guidedExport{
			CatalogVersion: strings.Join(versionList, ","),
			Kinds:          guidedKinds,
			Definitions:    guidedDefs,
		},
		TemplateCatalog: templateCatalogExport{Universes: universes, Characters: characters},
		Application:     appValues,
	}
	data, err := json.MarshalIndent(export, "", "  ")
	if err != nil {
		return nil, fmt.Errorf("defaults snapshot encode: %w", err)
	}
	ascii, err := asciiJSON(data)
	if err != nil {
		return nil, fmt.Errorf("defaults snapshot ascii: %w", err)
	}
	ascii = append(ascii, '\n')
	return ascii, nil
}

func templateItems(dir string, nameOf func([]byte) (string, error)) ([]templateItemExport, error) {
	out := []templateItemExport{}
	entries, err := os.ReadDir(dir)
	if err != nil {
		if os.IsNotExist(err) {
			return out, nil
		}
		return nil, err
	}
	names := make([]string, 0, len(entries))
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(strings.ToLower(entry.Name()), ".json") {
			continue
		}
		names = append(names, entry.Name())
	}
	sort.Strings(names)
	for _, name := range names {
		raw, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			return nil, err
		}
		canonical, err := nameOf(raw)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", name, err)
		}
		if canonical == "" {
			return nil, fmt.Errorf("%s: template name is required", name)
		}
		out = append(out, templateItemExport{
			Name:        canonical,
			DisplayName: identity.DisplayName(canonical),
		})
	}
	return out, nil
}

// asciiJSON escapes non-ASCII runes in JSON text as \uXXXX so generated files
// remain 7-bit ASCII. Non-ASCII bytes can only occur inside JSON strings.
func asciiJSON(data []byte) ([]byte, error) {
	var b strings.Builder
	b.Grow(len(data))
	for i := 0; i < len(data); {
		c := data[i]
		if c < 0x80 {
			b.WriteByte(c)
			i++
			continue
		}
		r, size := utf8.DecodeRune(data[i:])
		if r == '\uFFFD' && size == 1 {
			return nil, fmt.Errorf("invalid UTF-8 at byte %d", i)
		}
		writeJSONRuneEscape(&b, r)
		i += size
	}
	return []byte(b.String()), nil
}

func writeJSONRuneEscape(b *strings.Builder, r rune) {
	if r <= 0xFFFF {
		fmt.Fprintf(b, `\u%04x`, r)
		return
	}
	r -= 0x10000
	hi := 0xD800 + (r >> 10)
	lo := 0xDC00 + (r & 0x3FF)
	fmt.Fprintf(b, `\u%04x\u%04x`, hi, lo)
}
