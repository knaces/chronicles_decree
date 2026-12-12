package httpapi_test

import (
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"strconv"
	"strings"
	"testing"

	"chronicles-decree/server/src/themeid"
)

// TestReservedSegmentsCoverRoutes keeps themeid.Reserved a superset of every
// registered route's first path segment, so no route can double as a UI id.
func TestReservedSegmentsCoverRoutes(t *testing.T) {
	entries, err := os.ReadDir(".")
	if err != nil {
		t.Fatalf("read package dir: %v", err)
	}
	checked := 0
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() || !strings.HasSuffix(name, ".go") || strings.HasSuffix(name, "_test.go") {
			continue
		}
		fset := token.NewFileSet()
		file, err := parser.ParseFile(fset, name, nil, 0)
		if err != nil {
			t.Fatalf("parse %s: %v", name, err)
		}
		ast.Inspect(file, func(node ast.Node) bool {
			call, ok := node.(*ast.CallExpr)
			if !ok || len(call.Args) == 0 {
				return true
			}
			sel, ok := call.Fun.(*ast.SelectorExpr)
			if !ok || (sel.Sel.Name != "HandleFunc" && sel.Sel.Name != "Handle") {
				return true
			}
			lit, ok := call.Args[0].(*ast.BasicLit)
			if !ok || lit.Kind != token.STRING {
				return true
			}
			pattern, err := strconv.Unquote(lit.Value)
			if err != nil {
				return true
			}
			_, routePath := splitRoutePattern(pattern)
			if routePath == "/" {
				return true
			}
			seg := strings.TrimPrefix(routePath, "/")
			if i := strings.IndexByte(seg, '/'); i >= 0 {
				seg = seg[:i]
			}
			if seg == "" {
				t.Errorf("%s: route %q has no path segment", name, pattern)
				return true
			}
			checked++
			if !themeid.Reserved(seg) {
				t.Errorf("%s: route %q starts with %q, which is not in themeid.Reserved", name, pattern, seg)
			}
			return true
		})
	}
	if checked == 0 {
		t.Fatal("no route registrations found")
	}
}

// splitRoutePattern mirrors docsgen: a leading method token is split from the
// path; method-less patterns keep the whole string.
func splitRoutePattern(pattern string) (string, string) {
	method, routePath, ok := strings.Cut(strings.TrimSpace(pattern), " ")
	if !ok {
		return "", pattern
	}
	method = strings.ToUpper(method)
	switch method {
	case "GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS":
		return method, strings.TrimSpace(routePath)
	default:
		return "", pattern
	}
}
