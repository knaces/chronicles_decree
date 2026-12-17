// Package jsonschema owns the shared strict JSON-schema subset used by the
// defaults catalog validator and guided artifact validation: parsing for
// type/properties/required/additionalProperties/items/enum/minimum/maximum/
// exclusiveMinimum and both fail-fast (catalog) and collect-all (guided)
// validation. Dialect options preserve each caller's required/additional
// property defaults, ordering, and error wording.
package jsonschema

import (
	"encoding/json"
	"fmt"
	"math"
	"sort"
	"strings"
)

// Dialect selects the schema grammar options and validation behavior.
type Dialect int

const (
	// CatalogDialect is the shipped config catalog dialect: properties are
	// required unless marked optional, objects are closed by default, and
	// validation reports the first error with dotted paths.
	CatalogDialect Dialect = iota
	// GuidedDialect is the guided artifact dialect: required is an explicit
	// property list, objects allow additional properties by default, and
	// validation collects every field error.
	GuidedDialect
)

// Node is one compiled schema node. Properties is nil for non-object nodes.
type Node struct {
	Type                 string
	Properties           map[string]*Node
	Required             []string // guided explicit required order
	AdditionalProperties bool
	Items                *Node
	Enum                 []any
	Minimum              *float64
	Maximum              *float64
	ExclusiveMinimum     *float64
	Optional             bool // catalog dialect property optional marker
	Raw                  map[string]any
}

// Error is one validation failure at a dotted/indexed path.
type Error struct {
	Path    string
	Message string
}

func (e *Error) Error() string {
	if e == nil {
		return ""
	}
	if e.Path == "" {
		return e.Message
	}
	return e.Path + ": " + e.Message
}

var allowedTypes = map[string]bool{
	"object":  true,
	"array":   true,
	"string":  true,
	"number":  true,
	"integer": true,
	"boolean": true,
	"null":    true,
}

var catalogKeywords = map[string]bool{
	"type":                 true,
	"properties":           true,
	"additionalProperties": true,
	"items":                true,
	"enum":                 true,
	"minimum":              true,
	"maximum":              true,
	"exclusiveMinimum":     true,
	"optional":             true,
}

var guidedKeywords = map[string]bool{
	"type":                 true,
	"properties":           true,
	"required":             true,
	"additionalProperties": true,
	"items":                true,
	"enum":                 true,
	"minimum":              true,
	"maximum":              true,
	"exclusiveMinimum":     true,
	"description":          true,
	"title":                true,
}

// Parse compiles one raw schema value. Catalog raw values must be objects;
// guided raw values are objects (callers check top-level emptiness).
func Parse(raw any, path string, d Dialect) (*Node, error) {
	m, ok := raw.(map[string]any)
	if !ok {
		if d == GuidedDialect {
			return nil, fmt.Errorf("%s: expected object, got %s", DisplayPath(path), TypeName(raw))
		}
		return nil, fmt.Errorf("%s: expected schema object, got %s", DisplayPath(path), TypeName(raw))
	}
	allowed := catalogKeywords
	if d == GuidedDialect {
		allowed = guidedKeywords
	}
	for _, k := range SortedKeys(m) {
		if !allowed[k] {
			if d == GuidedDialect {
				return nil, fmt.Errorf("%s: unsupported schema keyword %q", DisplayPath(JoinPath(path, k)), k)
			}
			return nil, fmt.Errorf("%s: unknown schema keyword", JoinPath(path, k))
		}
	}
	typeRaw, ok := m["type"]
	if !ok {
		return nil, fmt.Errorf("%s: missing required keyword \"type\"", JoinPath(path, "type"))
	}
	typeStr, ok := typeRaw.(string)
	if !ok {
		return nil, fmt.Errorf("%s: expected string, got %s", JoinPath(path, "type"), TypeName(typeRaw))
	}
	if !allowedTypes[typeStr] {
		if d == GuidedDialect {
			return nil, fmt.Errorf("%s: unsupported schema type %q", JoinPath(path, "type"), typeStr)
		}
		return nil, fmt.Errorf("%s: unknown schema type %q", JoinPath(path, "type"), typeStr)
	}
	n := &Node{
		Type:                 typeStr,
		AdditionalProperties: d == GuidedDialect,
		Raw:                  m,
	}

	if rawOptional, ok := m["optional"]; ok {
		b, ok := rawOptional.(bool)
		if !ok {
			return nil, fmt.Errorf("%s: expected boolean, got %s", JoinPath(path, "optional"), TypeName(rawOptional))
		}
		n.Optional = b
	}
	if rawProps, ok := m["properties"]; ok {
		if n.Type != "object" {
			return nil, fmt.Errorf("%s: keyword \"properties\" is only valid for object schemas", JoinPath(path, "properties"))
		}
		props, ok := rawProps.(map[string]any)
		if !ok {
			return nil, fmt.Errorf("%s: expected object, got %s", JoinPath(path, "properties"), TypeName(rawProps))
		}
		n.Properties = make(map[string]*Node, len(props))
		for _, name := range SortedKeys(props) {
			childRaw := props[name]
			if d == GuidedDialect {
				if _, ok := childRaw.(map[string]any); !ok {
					// Guided properties coerce non-object children to an empty
					// schema so missing "type" is reported.
					childRaw = map[string]any{}
				}
			}
			child, err := Parse(childRaw, JoinPath(path, name), d)
			if err != nil {
				return nil, err
			}
			n.Properties[name] = child
		}
	}
	if rawReq, ok := m["required"]; ok {
		if d != GuidedDialect {
			return nil, fmt.Errorf("%s: unknown schema keyword", JoinPath(path, "required"))
		}
		if n.Type != "object" {
			return nil, fmt.Errorf("%s: keyword \"required\" is only valid for object schemas", JoinPath(path, "required"))
		}
		arr, ok := rawReq.([]any)
		if !ok {
			return nil, fmt.Errorf("%s: expected array, got %s", JoinPath(path, "required"), TypeName(rawReq))
		}
		seen := map[string]bool{}
		for _, item := range arr {
			name, ok := item.(string)
			if !ok || strings.TrimSpace(name) == "" {
				return nil, fmt.Errorf("%s: required entries must be non-empty strings", JoinPath(path, "required"))
			}
			if seen[name] {
				return nil, fmt.Errorf("%s: duplicate required property %q", JoinPath(path, "required"), name)
			}
			if _, declared := n.Properties[name]; !declared {
				return nil, fmt.Errorf("%s: required property %q is not declared in properties", JoinPath(path, "required"), name)
			}
			seen[name] = true
			n.Required = append(n.Required, name)
		}
	}
	if rawAP, ok := m["additionalProperties"]; ok {
		if n.Type != "object" {
			return nil, fmt.Errorf("%s: keyword \"additionalProperties\" is only valid for object schemas", JoinPath(path, "additionalProperties"))
		}
		b, ok := rawAP.(bool)
		if !ok {
			return nil, fmt.Errorf("%s: expected boolean, got %s", JoinPath(path, "additionalProperties"), TypeName(rawAP))
		}
		n.AdditionalProperties = b
	}
	if rawItems, ok := m["items"]; ok {
		if n.Type != "array" {
			return nil, fmt.Errorf("%s: keyword \"items\" is only valid for array schemas", JoinPath(path, "items"))
		}
		itemRaw := rawItems
		if d == GuidedDialect {
			if _, ok := rawItems.(map[string]any); !ok {
				return nil, fmt.Errorf("%s: expected object, got %s", JoinPath(path, "items"), TypeName(rawItems))
			}
		}
		child, err := Parse(itemRaw, JoinPath(path, "items"), d)
		if err != nil {
			return nil, err
		}
		n.Items = child
	}
	if n.Type == "array" && n.Items == nil {
		return nil, fmt.Errorf("%s: array schema requires \"items\"", JoinPath(path, "items"))
	}
	for _, keyword := range []string{"minimum", "maximum", "exclusiveMinimum"} {
		rawValue, ok := m[keyword]
		if !ok {
			continue
		}
		if n.Type != "number" && n.Type != "integer" {
			return nil, fmt.Errorf("%s: keyword %q is only valid for numeric schemas", JoinPath(path, keyword), keyword)
		}
		num, ok := NumericValue(rawValue)
		if !ok {
			return nil, fmt.Errorf("%s: expected number, got %s", JoinPath(path, keyword), TypeName(rawValue))
		}
		value := num
		switch keyword {
		case "minimum":
			n.Minimum = &value
		case "maximum":
			n.Maximum = &value
		case "exclusiveMinimum":
			n.ExclusiveMinimum = &value
		}
	}
	if n.Minimum != nil && n.Maximum != nil && *n.Minimum > *n.Maximum {
		return nil, fmt.Errorf("%s: minimum exceeds maximum", JoinPath(path, "minimum"))
	}
	if n.ExclusiveMinimum != nil && n.Maximum != nil && *n.ExclusiveMinimum >= *n.Maximum {
		return nil, fmt.Errorf("%s: exclusiveMinimum exceeds maximum", JoinPath(path, "exclusiveMinimum"))
	}
	if rawEnum, ok := m["enum"]; ok {
		arr, ok := rawEnum.([]any)
		if !ok {
			return nil, fmt.Errorf("%s: expected array, got %s", JoinPath(path, "enum"), TypeName(rawEnum))
		}
		if len(arr) == 0 {
			return nil, fmt.Errorf("%s: enum must not be empty", JoinPath(path, "enum"))
		}
		if d == CatalogDialect {
			chk := *n
			chk.Enum = nil
			for i, item := range arr {
				if err := ValidateFirst(&chk, item); err != nil {
					return nil, fmt.Errorf("%s[%d]: enum value does not match schema: %v", JoinPath(path, "enum"), i, err)
				}
			}
		}
		n.Enum = arr
	}
	return n, nil
}

// ValidateFirst validates v against root in catalog order and returns the
// first failure (nil when valid).
func ValidateFirst(root *Node, v any) *Error {
	return ValidateFirstAt(root, v, "")
}

// ValidateFirstAt validates v with an initial dotted path prefix.
func ValidateFirstAt(root *Node, v any, path string) *Error {
	return validateFirst(root, v, path)
}

func validateFirst(n *Node, v any, path string) *Error {
	if n == nil {
		return nil
	}
	if !TypeMatches(n.Type, v) {
		return &Error{Path: path, Message: fmt.Sprintf("expected %s, got %s", n.Type, TypeName(v))}
	}
	if n.Enum != nil && !enumContains(n.Enum, v, true) {
		return &Error{Path: path, Message: "value is not one of the allowed enum values"}
	}
	if n.Type == "number" || n.Type == "integer" {
		if f, ok := NumericValue(v); ok {
			if n.Minimum != nil && f < *n.Minimum {
				return &Error{Path: path, Message: fmt.Sprintf("value %v is less than minimum %v", f, *n.Minimum)}
			}
			if n.Maximum != nil && f > *n.Maximum {
				return &Error{Path: path, Message: fmt.Sprintf("value %v is greater than maximum %v", f, *n.Maximum)}
			}
			if n.ExclusiveMinimum != nil && f <= *n.ExclusiveMinimum {
				return &Error{Path: path, Message: fmt.Sprintf("value %v must be greater than exclusiveMinimum %v", f, *n.ExclusiveMinimum)}
			}
		}
	}
	switch n.Type {
	case "object":
		m := v.(map[string]any)
		if !n.AdditionalProperties {
			for _, k := range SortedKeys(m) {
				if _, declared := n.Properties[k]; !declared {
					return &Error{Path: JoinPath(path, k), Message: "unknown property"}
				}
			}
		}
		for _, k := range SortedKeys(n.Properties) {
			child := n.Properties[k]
			val, present := m[k]
			p := JoinPath(path, k)
			if !present {
				if !child.Optional {
					return &Error{Path: p, Message: "missing required property"}
				}
				continue
			}
			if err := validateFirst(child, val, p); err != nil {
				return err
			}
		}
	case "array":
		arr := v.([]any)
		if n.Items != nil {
			for i, item := range arr {
				if err := validateFirst(n.Items, item, IndexPath(path, i)); err != nil {
					return err
				}
			}
		}
	}
	return nil
}

// ValidateAll validates v against root and returns every failure in
// deterministic guided order.
func ValidateAll(root *Node, v any) []Error {
	var errs []Error
	validateAll(root, v, "", &errs)
	return errs
}

func validateAll(n *Node, v any, path string, errs *[]Error) {
	if n == nil {
		return
	}
	if !TypeMatches(n.Type, v) {
		*errs = append(*errs, Error{Path: path, Message: fmt.Sprintf("expected %s, got %s", n.Type, TypeName(v))})
		return
	}
	if n.Enum != nil && !enumContains(n.Enum, v, false) {
		*errs = append(*errs, Error{Path: path, Message: "value is not one of the allowed enum values"})
	}
	if n.Type == "number" || n.Type == "integer" {
		if f, ok := NumericValue(v); ok {
			if n.Minimum != nil && f < *n.Minimum {
				*errs = append(*errs, Error{Path: path, Message: fmt.Sprintf("value %v is less than minimum %v", f, *n.Minimum)})
			}
			if n.Maximum != nil && f > *n.Maximum {
				*errs = append(*errs, Error{Path: path, Message: fmt.Sprintf("value %v is greater than maximum %v", f, *n.Maximum)})
			}
			if n.ExclusiveMinimum != nil && f <= *n.ExclusiveMinimum {
				*errs = append(*errs, Error{Path: path, Message: fmt.Sprintf("value %v must be greater than exclusiveMinimum %v", f, *n.ExclusiveMinimum)})
			}
		}
	}
	switch n.Type {
	case "object":
		obj := v.(map[string]any)
		for _, name := range n.Required {
			if _, present := obj[name]; !present {
				*errs = append(*errs, Error{Path: JoinPath(path, name), Message: "missing required property"})
			}
		}
		if !n.AdditionalProperties {
			for _, name := range SortedKeys(obj) {
				if _, declared := n.Properties[name]; !declared {
					*errs = append(*errs, Error{Path: JoinPath(path, name), Message: "unknown property"})
				}
			}
		}
		for _, name := range SortedKeys(n.Properties) {
			value, present := obj[name]
			if !present {
				continue
			}
			validateAll(n.Properties[name], value, JoinPath(path, name), errs)
		}
	case "array":
		arr := v.([]any)
		if n.Items != nil {
			for i, item := range arr {
				validateAll(n.Items, item, fmt.Sprintf("%s[%d]", path, i), errs)
			}
		}
	}
}

// TypeMatches reports whether v has the named JSON schema type.
func TypeMatches(schemaType string, v any) bool {
	switch schemaType {
	case "object":
		_, ok := v.(map[string]any)
		return ok
	case "array":
		_, ok := v.([]any)
		return ok
	case "string":
		_, ok := v.(string)
		return ok
	case "boolean":
		_, ok := v.(bool)
		return ok
	case "null":
		return v == nil
	case "number":
		_, ok := NumericValue(v)
		return ok
	case "integer":
		f, ok := NumericValue(v)
		return ok && !math.IsNaN(f) && !math.IsInf(f, 0) && math.Trunc(f) == f
	default:
		return false
	}
}

// NumericValue converts any supported numeric representation to float64.
func NumericValue(v any) (float64, bool) {
	switch n := v.(type) {
	case float64:
		return n, true
	case float32:
		return float64(n), true
	case int:
		return float64(n), true
	case int8:
		return float64(n), true
	case int16:
		return float64(n), true
	case int32:
		return float64(n), true
	case int64:
		return float64(n), true
	case uint:
		return float64(n), true
	case uint8:
		return float64(n), true
	case uint16:
		return float64(n), true
	case uint32:
		return float64(n), true
	case uint64:
		return float64(n), true
	case json.Number:
		f, err := n.Float64()
		if err != nil {
			return 0, false
		}
		return f, true
	default:
		return 0, false
	}
}

// TypeName returns the JSON type name of v for error messages.
func TypeName(v any) string {
	switch v.(type) {
	case nil:
		return "null"
	case bool:
		return "boolean"
	case string:
		return "string"
	case float64, float32, int, int8, int16, int32, int64, uint, uint8, uint16, uint32, uint64, json.Number:
		return "number"
	case map[string]any:
		return "object"
	case []any:
		return "array"
	default:
		return fmt.Sprintf("%T", v)
	}
}

func enumContains(enum []any, v any, deep bool) bool {
	for _, item := range enum {
		if valuesEqual(item, v, deep) {
			return true
		}
	}
	return false
}

func valuesEqual(a, b any, deep bool) bool {
	if af, ok := NumericValue(a); ok {
		if bf, ok := NumericValue(b); ok {
			return af == bf
		}
		return false
	}
	switch av := a.(type) {
	case nil:
		return b == nil
	case bool:
		bv, ok := b.(bool)
		return ok && av == bv
	case string:
		bv, ok := b.(string)
		return ok && av == bv
	case []any:
		if !deep {
			return false
		}
		bv, ok := b.([]any)
		if !ok || len(av) != len(bv) {
			return false
		}
		for i := range av {
			if !valuesEqual(av[i], bv[i], deep) {
				return false
			}
		}
		return true
	case map[string]any:
		if !deep {
			return false
		}
		bv, ok := b.(map[string]any)
		if !ok || len(av) != len(bv) {
			return false
		}
		for k, item := range av {
			other, ok := bv[k]
			if !ok || !valuesEqual(item, other, deep) {
				return false
			}
		}
		return true
	default:
		return false
	}
}

// SortedKeys returns the map keys sorted ascending.
func SortedKeys[V any](m map[string]V) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

// JoinPath appends a dotted key segment to a path.
func JoinPath(path, key string) string {
	if path == "" {
		return key
	}
	return path + "." + key
}

// IndexPath appends an array index segment to a path.
func IndexPath(path string, index int) string {
	if path == "" {
		return fmt.Sprintf("[%d]", index)
	}
	return fmt.Sprintf("%s[%d]", path, index)
}

// DisplayPath renders the root path label.
func DisplayPath(path string) string {
	if path == "" {
		return "<root>"
	}
	return path
}
