package main

import (
	"encoding/json"
	"fmt"
	"path"
	"reflect"
	"sort"
	"strings"

	"chronicles-decree/server/internal/httpapi"
)

var (
	jsonMarshalerType = reflect.TypeOf((*json.Marshaler)(nil)).Elem()
	rawMessageType    = reflect.TypeOf(json.RawMessage(nil))
)

// shapeCatalog collects nested struct shapes referenced by route request and
// response types. Rendering is deterministic: types are keyed by display name
// and fields are sorted by JSON name.
type shapeCatalog struct {
	apiPkg string
	shapes map[string]*shape
}

type shape struct {
	Name   string
	Type   reflect.Type
	Custom bool
	Fields []shapeField
	nested []reflect.Type
}

type shapeField struct {
	JSON     string
	Go       string
	Type     string
	Required bool
	Notes    []string
	Nested   []string
}

func newShapeCatalog(apiPkg string) *shapeCatalog {
	return &shapeCatalog{apiPkg: apiPkg, shapes: map[string]*shape{}}
}

func apiPkgPath() string {
	return reflect.TypeOf(httpapi.Route{}).PkgPath()
}

func typeLabel(t reflect.Type, apiPkg string) string {
	switch {
	case t == nil:
		return "<nil>"
	case httpapi.IsNoRequest(t):
		return "NoRequest"
	case httpapi.IsEmpty(t):
		return "Empty"
	default:
		return renderGoType(t, apiPkg)
	}
}

func renderGoType(t reflect.Type, apiPkg string) string {
	if t == rawMessageType {
		return "json.RawMessage"
	}
	switch t.Kind() {
	case reflect.Pointer:
		return "*" + renderGoType(t.Elem(), apiPkg)
	case reflect.Slice:
		return "[]" + renderGoType(t.Elem(), apiPkg)
	case reflect.Array:
		return fmt.Sprintf("[%d]%s", t.Len(), renderGoType(t.Elem(), apiPkg))
	case reflect.Map:
		return "map[" + renderGoType(t.Key(), apiPkg) + "]" + renderGoType(t.Elem(), apiPkg)
	case reflect.Interface:
		if t.NumMethod() == 0 {
			return "any"
		}
	}
	if t.Name() != "" {
		if t.PkgPath() == "" || t.PkgPath() == apiPkg {
			return t.Name()
		}
		return path.Base(t.PkgPath()) + "." + t.Name()
	}
	return t.String()
}

func (c *shapeCatalog) shapeName(t reflect.Type) string {
	if t.Name() != "" {
		if t.PkgPath() == "" || t.PkgPath() == c.apiPkg {
			return t.Name()
		}
		return path.Base(t.PkgPath()) + "." + t.Name()
	}
	return renderGoType(t, c.apiPkg)
}

func isCustomMarshaler(t reflect.Type) bool {
	if t.Kind() != reflect.Struct {
		return false
	}
	if t.Implements(jsonMarshalerType) {
		return true
	}
	return reflect.PointerTo(t).Implements(jsonMarshalerType)
}

func renderStructuralShape(b *strings.Builder, t reflect.Type, cat *shapeCatalog) {
	fmt.Fprintf(b, "Type: `%s`\n\n", renderGoType(t, cat.apiPkg))
	if t.Kind() == reflect.Struct {
		sh := cat.describe(t)
		renderShape(b, sh, cat)
		return
	}
	refs := map[string]reflect.Type{}
	cat.collectRefs(t, refs)
	names := sortedKeys(refs)
	for _, name := range names {
		cat.register(refs[name])
	}
	if len(names) > 0 {
		fmt.Fprintf(b, "Nested shapes: %s\n", strings.Join(names, ", "))
	}
}

func renderShape(b *strings.Builder, sh *shape, cat *shapeCatalog) {
	if sh.Custom {
		b.WriteString("Custom JSON marshaling (`encoding/json.Marshaler`); the JSON shape is produced by the type's `MarshalJSON` method.\n")
		return
	}
	if len(sh.Fields) == 0 {
		b.WriteString("Empty JSON object `{}`.\n")
		return
	}
	b.WriteString("| JSON field | Go field | Go type | Required | Notes |\n")
	b.WriteString("|---|---|---|---|---|\n")
	for _, f := range sh.Fields {
		required := "yes"
		if !f.Required {
			required = "no"
		}
		notes := "-"
		if len(f.Notes) > 0 {
			notes = mdCell(strings.Join(f.Notes, "; "))
		}
		fmt.Fprintf(b, "| `%s` | %s | `%s` | %s | %s |\n",
			mdCell(f.JSON), mdCell(f.Go), mdCell(f.Type), required, notes)
	}
}

func (c *shapeCatalog) describe(t reflect.Type) *shape {
	sh := c.buildShape(t)
	for _, nt := range sh.nested {
		c.register(nt)
	}
	return sh
}

func (c *shapeCatalog) register(t reflect.Type) *shape {
	name := c.shapeName(t)
	if existing, ok := c.shapes[name]; ok {
		return existing
	}
	sh := c.buildShape(t)
	sh.Name = name
	c.shapes[name] = sh
	for _, nt := range sh.nested {
		c.register(nt)
	}
	return sh
}

type rawField struct {
	field     reflect.StructField
	jsonName  string
	opts      []string
	noNameTag bool
}

func (c *shapeCatalog) buildShape(t reflect.Type) *shape {
	sh := &shape{Name: c.shapeName(t), Type: t}
	if isCustomMarshaler(t) {
		sh.Custom = true
		return sh
	}
	raw := c.collectFields(t, map[reflect.Type]bool{})
	nested := map[string]reflect.Type{}
	for _, rf := range raw {
		refs := map[string]reflect.Type{}
		c.collectRefs(rf.field.Type, refs)
		var notes []string
		var nestedNames []string
		if rf.noNameTag {
			notes = append(notes, "no json name tag (uses Go field name)")
		}
		if len(refs) > 0 {
			names := sortedKeys(refs)
			nestedNames = names
			notes = append(notes, "nested shape: "+strings.Join(names, ", "))
			for _, n := range names {
				nested[n] = refs[n]
			}
		}
		sh.Fields = append(sh.Fields, shapeField{
			JSON:     rf.jsonName,
			Go:       rf.field.Name,
			Type:     renderGoType(rf.field.Type, c.apiPkg),
			Required: !hasOmitEmpty(rf.opts),
			Notes:    notes,
			Nested:   nestedNames,
		})
	}
	for _, n := range sortedKeys(nested) {
		sh.nested = append(sh.nested, nested[n])
	}
	return sh
}

func (c *shapeCatalog) collectFields(t reflect.Type, visiting map[reflect.Type]bool) []rawField {
	if t.Kind() != reflect.Struct || visiting[t] {
		return nil
	}
	visiting[t] = true
	defer delete(visiting, t)
	var out []rawField
	for i := 0; i < t.NumField(); i++ {
		f := t.Field(i)
		if f.PkgPath != "" {
			continue // unexported
		}
		tag := f.Tag.Get("json")
		if tag == "-" {
			continue
		}
		name, opts := parseJSONTag(tag)
		if f.Anonymous {
			ft := f.Type
			if ft.Kind() == reflect.Pointer {
				ft = ft.Elem()
			}
			if name == "" && ft.Kind() == reflect.Struct {
				out = append(out, c.collectFields(ft, visiting)...)
				continue
			}
		}
		noNameTag := name == ""
		if name == "" {
			name = f.Name
		}
		out = append(out, rawField{field: f, jsonName: name, opts: opts, noNameTag: noNameTag})
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].jsonName < out[j].jsonName })
	return out
}

func (c *shapeCatalog) collectRefs(t reflect.Type, out map[string]reflect.Type) {
	switch t.Kind() {
	case reflect.Pointer, reflect.Slice, reflect.Array:
		c.collectRefs(t.Elem(), out)
	case reflect.Map:
		c.collectRefs(t.Elem(), out)
	case reflect.Struct:
		if t.Name() != "" {
			out[c.shapeName(t)] = t
		}
	}
}

func parseJSONTag(tag string) (string, []string) {
	if tag == "" {
		return "", nil
	}
	parts := strings.Split(tag, ",")
	if len(parts) == 1 {
		return parts[0], nil
	}
	return parts[0], parts[1:]
}

func hasOmitEmpty(opts []string) bool {
	for _, opt := range opts {
		if opt == "omitempty" {
			return true
		}
	}
	return false
}
