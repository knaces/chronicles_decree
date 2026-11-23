// Request-body reference generated from the Go wire types (D-015).
//
// Every `route(...)` handler in httpapi decodes exactly one JSON body; the
// handler's closure parameter names that type. Joining the handler to its
// struct gives a field-level "what can I send" table that no curated prose can
// drift from.
package main

import (
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"path/filepath"
	"sort"
	"strings"
)

// wireRequest is one decoded request body: a type and the routes using it.
type wireRequest struct {
	Type   string
	Routes []string
	// Source is the defining file ("" when the type was not found).
	Source string
	Fields []wireField
}

// wireField is one exported struct field.
type wireField struct {
	Name string
	JSON string
	Type string
	Doc  string
}

// buildTypesDoc renders docs/generated/api-requests.md.
func buildTypesDoc(root string) (string, error) {
	structs, err := indexStructs(filepath.Join(root, "server", "src"), root)
	if err != nil {
		return "", err
	}
	requests, err := scanRequestTypes(filepath.Join(root, "server", "src", "httpapi"), root, structs)
	if err != nil {
		return "", err
	}

	var b strings.Builder
	b.WriteString("# API request bodies\n\n")
	b.WriteString("Generated from the `route(...)` handlers in `server/src/httpapi`: ")
	b.WriteString("each write route decodes one JSON body (strict decode, unknown fields rejected).\n\n")
	b.WriteString("| Request type | Routes |\n|---|---|\n")
	for _, req := range requests {
		fmt.Fprintf(&b, "| `%s` | %s |\n", md(req.Type), md(strings.Join(req.Routes, ", ")))
	}
	b.WriteString("\n")

	for _, req := range requests {
		fmt.Fprintf(&b, "## `%s`\n\n", md(req.Type))
		if req.Source != "" {
			fmt.Fprintf(&b, "Defined in `%s`.\n\n", req.Source)
		}
		if len(req.Fields) == 0 {
			b.WriteString("_No exported fields found (custom JSON decoding or a non-struct type)._\n\n")
			continue
		}
		b.WriteString("| Field | JSON | Type | Notes |\n|---|---|---|---|\n")
		for _, f := range req.Fields {
			jsonName := f.JSON
			if jsonName == "" {
				jsonName = "—"
			} else {
				jsonName = "`" + jsonName + "`"
			}
			fmt.Fprintf(&b, "| `%s` | %s | `%s` | %s |\n", f.Name, jsonName, md(f.Type), md(f.Doc))
		}
		b.WriteString("\n")
	}
	return b.String(), nil
}

// structIndex maps "pkgdir.Type" (and bare "Type" for unique names) to a struct.
type structIndex struct {
	byQualified map[string]*wireStruct
	byName      map[string][]*wireStruct
	// aliases maps "pkgdir.Type" to the type it refers to ("other.Type" or a
	// bare name in the same package), so a request type declared as an alias
	// (`type StateEntry = chatsettings.StateEntry`) still documents its fields.
	aliases map[string]string
	// pkgDirs maps a package name to its source directory (both usually match;
	// the map keeps aliases honest when they do not).
	pkgDirs map[string]string
}

type wireStruct struct {
	Name   string
	Source string
	Fields []wireField
}

func indexStructs(srcDir, root string) (*structIndex, error) {
	idx := &structIndex{
		byQualified: map[string]*wireStruct{},
		byName:      map[string][]*wireStruct{},
		aliases:     map[string]string{},
		pkgDirs:     map[string]string{},
	}
	err := filepath.WalkDir(srcDir, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".go") ||
			strings.HasSuffix(entry.Name(), "_test.go") {
			return nil
		}
		fset := token.NewFileSet()
		file, err := parser.ParseFile(fset, path, nil, parser.ParseComments)
		if err != nil {
			return nil
		}
		rel, _ := filepath.Rel(root, path)
		rel = filepath.ToSlash(rel)
		pkgDir := packageDir(rel)
		if _, seen := idx.pkgDirs[file.Name.Name]; !seen {
			idx.pkgDirs[file.Name.Name] = pkgDir
		}
		for _, decl := range file.Decls {
			gen, ok := decl.(*ast.GenDecl)
			if !ok || gen.Tok != token.TYPE {
				continue
			}
			for _, spec := range gen.Specs {
				ts, ok := spec.(*ast.TypeSpec)
				if !ok {
					continue
				}
				st, ok := ts.Type.(*ast.StructType)
				if !ok {
					// A type alias or a defined type over another named type:
					// remember the target so request docs can follow it.
					if target, ok := aliasTarget(fset, ts.Type); ok {
						idx.aliases[pkgDir+"."+ts.Name.Name] = target
					}
					continue
				}
				ws := &wireStruct{Name: ts.Name.Name, Source: rel, Fields: structFields(fset, st)}
				idx.byQualified[pkgDir+"."+ws.Name] = ws
				idx.byName[ws.Name] = append(idx.byName[ws.Name], ws)
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return idx, nil
}

// structFields renders exported fields, including embedded structs.
func structFields(fset *token.FileSet, st *ast.StructType) []wireField {
	var out []wireField
	for _, field := range st.Fields.List {
		doc := ""
		if field.Doc != nil {
			doc = field.Doc.Text()
		} else if field.Comment != nil {
			doc = field.Comment.Text()
		}
		typ := exprString(fset, field.Type)
		if len(field.Names) == 0 {
			out = append(out, wireField{Name: "(embedded)", Type: typ, Doc: doc})
			continue
		}
		for _, name := range field.Names {
			if !name.IsExported() || jsonIgnored(field.Tag) {
				continue
			}
			out = append(out, wireField{
				Name: name.Name,
				JSON: jsonTag(field.Tag),
				Type: typ,
				Doc:  doc,
			})
		}
	}
	return out
}

// jsonTag returns the JSON name from a struct tag ("" when absent or "-").
func jsonTag(tag *ast.BasicLit) string {
	if tag == nil {
		return ""
	}
	raw := strings.Trim(tag.Value, "`")
	const marker = `json:"`
	idx := strings.Index(raw, marker)
	if idx < 0 {
		return ""
	}
	rest := raw[idx+len(marker):]
	end := strings.IndexByte(rest, '"')
	if end < 0 {
		return ""
	}
	name, _, _ := strings.Cut(rest[:end], ",")
	if name == "-" {
		return ""
	}
	return name
}

// jsonIgnored reports a `json:"-"` field (not part of the wire shape).
func jsonIgnored(tag *ast.BasicLit) bool {
	if tag == nil {
		return false
	}
	raw := strings.Trim(tag.Value, "`")
	return strings.Contains(raw, `json:"-"`)
}

// packageDir maps "server/src/chat/prompt/prompt.go" to "chat/prompt".
func packageDir(rel string) string {
	rel = strings.TrimPrefix(rel, "server/src/")
	if slash := strings.LastIndex(rel, "/"); slash >= 0 {
		return rel[:slash]
	}
	return rel
}

// scanRequestTypes finds `route(...)` handlers and joins their request type to
// the route table.
func scanRequestTypes(dir, root string, structs *structIndex) ([]wireRequest, error) {
	entries, err := readDirSorted(dir)
	if err != nil {
		return nil, err
	}
	// handler name -> request type as written in the closure.
	type requestSpec struct {
		name   string
		fields []wireField
	}
	byHandler := map[string]requestSpec{}
	for _, entry := range entries {
		if !strings.HasSuffix(entry.Name(), ".go") || strings.HasSuffix(entry.Name(), "_test.go") {
			continue
		}
		fset := token.NewFileSet()
		file, err := parser.ParseFile(fset, filepath.Join(dir, entry.Name()), nil, 0)
		if err != nil {
			return nil, fmt.Errorf("parse %s: %w", entry.Name(), err)
		}
		for _, decl := range file.Decls {
			fn, ok := decl.(*ast.FuncDecl)
			if !ok || fn.Body == nil {
				continue
			}
			ast.Inspect(fn.Body, func(node ast.Node) bool {
				call, ok := node.(*ast.CallExpr)
				if !ok || len(call.Args) < 4 {
					return true
				}
				if ident, ok := call.Fun.(*ast.Ident); !ok || ident.Name != "route" {
					return true
				}
				lit, ok := call.Args[len(call.Args)-1].(*ast.FuncLit)
				if !ok || lit.Type.Params == nil || len(lit.Type.Params.List) < 2 {
					return true
				}
				t := lit.Type.Params.List[1].Type
				spec := requestSpec{name: exprString(fset, t)}
				// An inline struct request body has no named definition; label
				// it by its handler so two shapes cannot merge.
				if st, ok := t.(*ast.StructType); ok {
					spec.name = "(inline struct) " + fn.Name.Name
					spec.fields = structFields(fset, st)
				}
				byHandler[fn.Name.Name] = spec
				return true
			})
		}
	}
	if len(byHandler) == 0 {
		return nil, nil
	}

	routes, err := scanHTTPRoutes(dir, root)
	if err != nil {
		return nil, err
	}
	byType := map[string]*wireRequest{}
	for _, route := range routes {
		if route.Method == "GET" || route.Method == "HEAD" {
			continue
		}
		typeName := byHandler[handlerName(route.Handler)]
		if typeName.name == "" {
			continue
		}
		req, ok := byType[typeName.name]
		if !ok {
			req = &wireRequest{Type: typeName.name, Fields: typeName.fields}
			byType[typeName.name] = req
		}
		req.Routes = append(req.Routes, route.Method+" "+route.Path)
	}

	var out []wireRequest
	for _, req := range byType {
		sort.Strings(req.Routes)
		if len(req.Fields) == 0 {
			if ws := resolveStruct(structs, req.Type); ws != nil {
				req.Source = ws.Source
				req.Fields = ws.Fields
			}
		}
		out = append(out, *req)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Type < out[j].Type })
	return out, nil
}

// handlerName reduces a registered handler expression (`h.createCharacter`,
// `(*Handler).getCharacter`) to the declaring function name.
func handlerName(expr string) string {
	expr = strings.TrimSpace(expr)
	if idx := strings.LastIndex(expr, "."); idx >= 0 {
		return expr[idx+1:]
	}
	return expr
}

// resolveStruct maps a written type ("character.Character", "*settingsPatch")
// to its definition, following type aliases.
func resolveStruct(structs *structIndex, written string) *wireStruct {
	name := strings.TrimPrefix(strings.TrimSpace(written), "*")
	if pkg, typeName, ok := strings.Cut(name, "."); ok {
		if ws, found := structs.byQualified[pkg+"."+typeName]; found {
			return ws
		}
		if target, found := structs.aliases[pkg+"."+typeName]; found {
			return structs.resolveAlias(pkg, target, 0)
		}
		// A package alias or a nested package path: fall back to a unique name.
	}
	candidates := structs.byName[name]
	if len(candidates) == 1 {
		return candidates[0]
	}
	return nil
}

// aliasTarget reports the named type an alias or defined type points at.
func aliasTarget(fset *token.FileSet, expr ast.Expr) (string, bool) {
	switch expr.(type) {
	case *ast.Ident, *ast.SelectorExpr:
		target := strings.TrimPrefix(exprString(fset, expr), "*")
		if target == "" || strings.ContainsAny(target, "[](){}") {
			return "", false
		}
		return target, true
	default:
		return "", false
	}
}

// resolveAlias follows an alias chain to the struct it names (bounded, so a
// cycle cannot hang docs generation).
func (idx *structIndex) resolveAlias(pkgDir, target string, depth int) *wireStruct {
	if depth > 8 {
		return nil
	}
	pkg, typeName, qualified := strings.Cut(strings.TrimPrefix(target, "*"), ".")
	if !qualified {
		pkg, typeName = pkgDir, target
	} else if dir, ok := idx.pkgDirs[pkg]; ok {
		pkg = dir
	}
	key := pkg + "." + typeName
	if ws, found := idx.byQualified[key]; found {
		return ws
	}
	if next, found := idx.aliases[key]; found {
		return idx.resolveAlias(pkg, next, depth+1)
	}
	return nil
}
