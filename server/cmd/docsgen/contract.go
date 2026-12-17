package main

import (
	"encoding/json"
	"reflect"
	"sort"

	"chronicles-decree/server/internal/httpapi"
)

const contractVersion = 1

// contractDocument is the machine-readable HTTP contract emitted as
// docs/generated/http-contract.json. The shape is frozen for UI checks:
// top-level version/generated_by/routes/shapes, deterministic ordering.
type contractDocument struct {
	Version     int                      `json:"version"`
	GeneratedBy string                   `json:"generated_by"`
	Routes      []contractRoute          `json:"routes"`
	Shapes      map[string]contractShape `json:"shapes"`
}

type contractRoute struct {
	Method   string       `json:"method"`
	Path     string       `json:"path"`
	Access   string       `json:"access"`
	Summary  string       `json:"summary"`
	Stream   bool         `json:"stream"`
	Request  contractBody `json:"request"`
	Response contractBody `json:"response"`
}

type contractBody struct {
	Kind  string  `json:"kind"`
	Type  string  `json:"type"`
	Shape *string `json:"shape"`
}

type contractShape struct {
	Custom bool                 `json:"custom"`
	Empty  bool                 `json:"empty"`
	Fields []contractShapeField `json:"fields"`
}

type contractShapeField struct {
	JSON     string   `json:"json"`
	Go       string   `json:"go"`
	Type     string   `json:"type"`
	Required bool     `json:"required"`
	Nested   []string `json:"nested"`
}

// renderHTTPContract derives the JSON route/shape contract from the same
// sorted route slice used for the Markdown reference.
func renderHTTPContract(routes []httpapi.Route) ([]byte, error) {
	cat := newShapeCatalog(apiPkgPath())
	doc := contractDocument{
		Version:     contractVersion,
		GeneratedBy: "server/cmd/docsgen",
		Routes:      make([]contractRoute, 0, len(routes)),
		Shapes:      map[string]contractShape{},
	}
	for _, rt := range routes {
		doc.Routes = append(doc.Routes, contractRoute{
			Method:   rt.Method,
			Path:     rt.Path,
			Access:   string(rt.Access),
			Summary:  rt.Summary,
			Stream:   rt.Stream,
			Request:  contractRequestBody(rt, cat),
			Response: contractResponseBody(rt.Response, cat),
		})
	}
	for _, name := range sortedKeys(cat.shapes) {
		sh := cat.shapes[name]
		doc.Shapes[name] = contractShapeFrom(sh)
	}
	out, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		return nil, err
	}
	out = append(out, '\n')
	return out, nil
}

func contractRequestBody(rt httpapi.Route, cat *shapeCatalog) contractBody {
	if _, ok := rawUploadBodyFor(rt); ok {
		return contractBody{Kind: "raw_upload", Type: typeLabel(rt.Request, cat.apiPkg)}
	}
	switch {
	case httpapi.IsNoRequest(rt.Request):
		return contractBody{Kind: "none", Type: typeLabel(rt.Request, cat.apiPkg)}
	case httpapi.IsEmpty(rt.Request):
		return contractBody{Kind: "empty", Type: typeLabel(rt.Request, cat.apiPkg)}
	default:
		return contractBody{
			Kind:  "json",
			Type:  typeLabel(rt.Request, cat.apiPkg),
			Shape: cat.contractShapeRef(rt.Request),
		}
	}
}

func contractResponseBody(t reflect.Type, cat *shapeCatalog) contractBody {
	switch {
	case isNoContent(t):
		return contractBody{Kind: "no_content", Type: typeLabel(t, cat.apiPkg)}
	case httpapi.IsEmpty(t):
		return contractBody{Kind: "empty", Type: typeLabel(t, cat.apiPkg)}
	case httpapi.IsNoRequest(t):
		return contractBody{Kind: "none", Type: typeLabel(t, cat.apiPkg)}
	case t.Kind() == reflect.Struct && isCustomMarshaler(t):
		return contractBody{
			Kind:  "custom",
			Type:  typeLabel(t, cat.apiPkg),
			Shape: cat.contractShapeRef(t),
		}
	default:
		return contractBody{
			Kind:  "json",
			Type:  typeLabel(t, cat.apiPkg),
			Shape: cat.contractShapeRef(t),
		}
	}
}

// contractShapeRef registers the root and nested struct shapes for t and
// returns the catalog name when t is a named struct, else nil.
func (c *shapeCatalog) contractShapeRef(t reflect.Type) *string {
	if t.Kind() == reflect.Struct {
		if t.Name() != "" {
			sh := c.register(t)
			name := sh.Name
			return &name
		}
		c.describe(t)
		return nil
	}
	refs := map[string]reflect.Type{}
	c.collectRefs(t, refs)
	for _, name := range sortedKeys(refs) {
		c.register(refs[name])
	}
	return nil
}

func contractShapeFrom(sh *shape) contractShape {
	out := contractShape{
		Custom: sh.Custom,
		Empty:  !sh.Custom && len(sh.Fields) == 0,
		Fields: make([]contractShapeField, 0, len(sh.Fields)),
	}
	fields := append([]shapeField(nil), sh.Fields...)
	sort.SliceStable(fields, func(i, j int) bool { return fields[i].JSON < fields[j].JSON })
	for _, f := range fields {
		nested := append([]string(nil), f.Nested...)
		if nested == nil {
			nested = []string{}
		}
		sort.Strings(nested)
		out.Fields = append(out.Fields, contractShapeField{
			JSON:     f.JSON,
			Go:       f.Go,
			Type:     f.Type,
			Required: f.Required,
			Nested:   nested,
		})
	}
	return out
}
