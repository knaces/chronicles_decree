package extensions

import (
	"bytes"
	"encoding/json"
	"fmt"
	"math"
	"reflect"
	"sort"
	"strconv"
	"unicode/utf8"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/library"
)

// schemaNode is the validated JSON-Schema-subset node owned by a namespace.
type schemaNode struct {
	types             []string
	properties        map[string]*schemaNode
	required          []string
	additionalAllowed *bool
	additionalSchema  *schemaNode
	items             *schemaNode
	enum              []any
	hasEnum           bool
	minimum           *float64
	maximum           *float64
	minLength         *int
	maxLength         *int
	minItems          *int
	maxItems          *int
}

var schemaTypes = map[string]bool{
	"object": true, "array": true, "string": true,
	"number": true, "integer": true, "boolean": true, "null": true,
}

var schemaKeywords = map[string]bool{
	"type": true, "properties": true, "required": true,
	"additionalProperties": true, "items": true, "enum": true,
	"minimum": true, "maximum": true, "minLength": true,
	"maxLength": true, "minItems": true, "maxItems": true,
	"default": true, "description": true, "title": true,
}

// maxSchemaDepth bounds nesting: every level reads the rest of the text again,
// so a card with thousands of levels would keep the server busy for seconds.
const maxSchemaDepth = 64

// parseSchema validates one schema-subset object and returns its node.
func parseSchema(raw json.RawMessage, path string) (*schemaNode, error) {
	return parseSchemaLevel(raw, path, 1)
}

func parseSchemaLevel(raw json.RawMessage, path string, depth int) (*schemaNode, error) {
	if depth > maxSchemaDepth {
		return nil, apperr.Validation("invalid extension definition",
			fmt.Sprintf("schema is nested deeper than %d levels", maxSchemaDepth))
	}
	fields, err := objectFields(raw, path)
	if err != nil {
		return nil, err
	}
	node := &schemaNode{}
	keys := make([]string, 0, len(fields))
	for key := range fields {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	for _, key := range keys {
		value := fields[key]
		fieldPath := path + "." + key
		if !schemaKeywords[key] {
			return nil, apperr.Validation("invalid extension definition",
				fmt.Sprintf("%s: unsupported schema keyword %q", fieldPath, key))
		}
		switch key {
		case "type":
			types, err := parseSchemaTypes(value, fieldPath)
			if err != nil {
				return nil, err
			}
			node.types = types
		case "properties":
			props, err := objectFields(value, fieldPath)
			if err != nil {
				return nil, err
			}
			node.properties = make(map[string]*schemaNode, len(props))
			propNames := make([]string, 0, len(props))
			for name := range props {
				propNames = append(propNames, name)
			}
			sort.Strings(propNames)
			for _, name := range propNames {
				if name == "" {
					return nil, apperr.Validation("invalid extension definition",
						fieldPath+": property name must not be empty")
				}
				child, err := parseSchemaLevel(props[name], fieldPath+"."+name, depth+1)
				if err != nil {
					return nil, err
				}
				node.properties[name] = child
			}
		case "required":
			list, err := parseStringArray(value, fieldPath)
			if err != nil {
				return nil, err
			}
			seen := make(map[string]bool, len(list))
			for _, name := range list {
				if name == "" {
					return nil, apperr.Validation("invalid extension definition",
						fieldPath+": required property name must not be empty")
				}
				if seen[name] {
					return nil, apperr.Validation("invalid extension definition",
						fmt.Sprintf("%s: duplicate required property %q", fieldPath, name))
				}
				seen[name] = true
			}
			node.required = list
		case "additionalProperties":
			trimmed := bytes.TrimSpace(value)
			if bytes.Equal(trimmed, []byte("true")) || bytes.Equal(trimmed, []byte("false")) {
				allowed := bytes.Equal(trimmed, []byte("true"))
				node.additionalAllowed = &allowed
				continue
			}
			if len(trimmed) == 0 || trimmed[0] != '{' {
				return nil, apperr.Validation("invalid extension definition",
					fieldPath+": must be a boolean or schema object")
			}
			child, err := parseSchemaLevel(trimmed, fieldPath, depth+1)
			if err != nil {
				return nil, err
			}
			node.additionalSchema = child
		case "items":
			trimmed := bytes.TrimSpace(value)
			if len(trimmed) == 0 || trimmed[0] != '{' {
				return nil, apperr.Validation("invalid extension definition",
					fieldPath+": must be a schema object")
			}
			child, err := parseSchemaLevel(trimmed, fieldPath, depth+1)
			if err != nil {
				return nil, err
			}
			node.items = child
		case "enum":
			decoded, err := library.DecodeStrictJSONValue(value)
			if err != nil {
				return nil, apperr.Validation("invalid extension definition", fieldPath+": "+library.ErrorText(err))
			}
			list, ok := decoded.([]any)
			if !ok {
				return nil, apperr.Validation("invalid extension definition", fieldPath+": must be an array")
			}
			node.enum = list
			node.hasEnum = true
		case "minimum", "maximum":
			n, err := parseJSONNumber(value, fieldPath)
			if err != nil {
				return nil, err
			}
			if key == "minimum" {
				node.minimum = &n
			} else {
				node.maximum = &n
			}
		case "minLength", "maxLength", "minItems", "maxItems":
			n, err := parseNonNegativeInt(value, fieldPath)
			if err != nil {
				return nil, err
			}
			switch key {
			case "minLength":
				node.minLength = &n
			case "maxLength":
				node.maxLength = &n
			case "minItems":
				node.minItems = &n
			case "maxItems":
				node.maxItems = &n
			}
		case "default":
			if _, err := library.DecodeStrictJSONValue(value); err != nil {
				return nil, apperr.Validation("invalid extension definition", fieldPath+": "+library.ErrorText(err))
			}
		case "description", "title":
			if _, err := parseJSONString(value, fieldPath); err != nil {
				return nil, err
			}
		}
	}
	return node, nil
}

func parseSchemaTypes(raw json.RawMessage, fieldPath string) ([]string, error) {
	decoded, err := library.DecodeStrictJSONValue(raw)
	if err != nil {
		return nil, apperr.Validation("invalid extension definition", fieldPath+": "+library.ErrorText(err))
	}
	var rawTypes []string
	switch value := decoded.(type) {
	case string:
		rawTypes = []string{value}
	case []any:
		if len(value) == 0 {
			return nil, apperr.Validation("invalid extension definition", fieldPath+": type array must not be empty")
		}
		rawTypes = make([]string, 0, len(value))
		for _, item := range value {
			s, ok := item.(string)
			if !ok {
				return nil, apperr.Validation("invalid extension definition", fieldPath+": type array entries must be strings")
			}
			rawTypes = append(rawTypes, s)
		}
	default:
		return nil, apperr.Validation("invalid extension definition", fieldPath+": must be a string or string array")
	}
	out := make([]string, 0, len(rawTypes))
	seen := make(map[string]bool, len(rawTypes))
	for _, item := range rawTypes {
		if !schemaTypes[item] {
			return nil, apperr.Validation("invalid extension definition",
				fmt.Sprintf("%s: unknown type %q", fieldPath, item))
		}
		if seen[item] {
			return nil, apperr.Validation("invalid extension definition",
				fmt.Sprintf("%s: duplicate type %q", fieldPath, item))
		}
		seen[item] = true
		out = append(out, item)
	}
	return out, nil
}

func parseStringArray(raw json.RawMessage, fieldPath string) ([]string, error) {
	decoded, err := library.DecodeStrictJSONValue(raw)
	if err != nil {
		return nil, apperr.Validation("invalid extension definition", fieldPath+": "+library.ErrorText(err))
	}
	list, ok := decoded.([]any)
	if !ok {
		return nil, apperr.Validation("invalid extension definition", fieldPath+": must be a string array")
	}
	out := make([]string, 0, len(list))
	for i, item := range list {
		s, ok := item.(string)
		if !ok {
			return nil, apperr.Validation("invalid extension definition",
				fmt.Sprintf("%s[%d]: must be a string", fieldPath, i))
		}
		out = append(out, s)
	}
	return out, nil
}

func parseJSONNumber(raw json.RawMessage, fieldPath string) (float64, error) {
	decoded, err := library.DecodeStrictJSONValue(raw)
	if err != nil {
		return 0, apperr.Validation("invalid extension definition", fieldPath+": "+library.ErrorText(err))
	}
	num, ok := decoded.(json.Number)
	if !ok {
		return 0, apperr.Validation("invalid extension definition", fieldPath+": must be a number")
	}
	f, err := strconv.ParseFloat(string(num), 64)
	if err != nil || math.IsNaN(f) || math.IsInf(f, 0) {
		return 0, apperr.Validation("invalid extension definition", fieldPath+": must be a finite number")
	}
	return f, nil
}

func parseNonNegativeInt(raw json.RawMessage, fieldPath string) (int, error) {
	decoded, err := library.DecodeStrictJSONValue(raw)
	if err != nil {
		return 0, apperr.Validation("invalid extension definition", fieldPath+": "+library.ErrorText(err))
	}
	num, ok := decoded.(json.Number)
	if !ok {
		return 0, apperr.Validation("invalid extension definition", fieldPath+": must be a non-negative integer")
	}
	n, err := strconv.ParseInt(string(num), 10, 64)
	if err != nil || n < 0 || int64(int(n)) != n {
		return 0, apperr.Validation("invalid extension definition", fieldPath+": must be a non-negative integer")
	}
	return int(n), nil
}

// validateValue validates value against node using msg for validation errors.
func validateValue(node *schemaNode, value any, msg, fieldPath string) error {
	if node == nil {
		return nil
	}
	if len(node.types) > 0 {
		matched := false
		for _, typ := range node.types {
			if matchesType(typ, value) {
				matched = true
				break
			}
		}
		if !matched {
			return apperr.Validation(msg,
				fmt.Sprintf("%s: value does not match type %s", fieldPath, formatTypes(node.types)))
		}
	}
	if object, ok := value.(map[string]any); ok {
		if len(node.required) > 0 {
			for _, name := range node.required {
				if _, exists := object[name]; !exists {
					return apperr.Validation(msg,
						fmt.Sprintf("%s: missing required property %q", fieldPath, name))
				}
			}
		}
		keys := make([]string, 0, len(object))
		for key := range object {
			keys = append(keys, key)
		}
		sort.Strings(keys)
		for _, key := range keys {
			child := object[key]
			if node.properties != nil {
				if prop, exists := node.properties[key]; exists {
					if err := validateValue(prop, child, msg, fieldPath+"."+key); err != nil {
						return err
					}
					continue
				}
			}
			if node.additionalSchema != nil {
				if err := validateValue(node.additionalSchema, child, msg, fieldPath+"."+key); err != nil {
					return err
				}
				continue
			}
			if node.additionalAllowed != nil && !*node.additionalAllowed {
				return apperr.Validation(msg,
					fmt.Sprintf("%s: additional property %q is not allowed", fieldPath, key))
			}
		}
	}
	if list, ok := value.([]any); ok {
		if node.items != nil {
			for i, item := range list {
				if err := validateValue(node.items, item, msg, fmt.Sprintf("%s[%d]", fieldPath, i)); err != nil {
					return err
				}
			}
		}
		if node.minItems != nil && len(list) < *node.minItems {
			return apperr.Validation(msg,
				fmt.Sprintf("%s: array has %d items, minimum is %d", fieldPath, len(list), *node.minItems))
		}
		if node.maxItems != nil && len(list) > *node.maxItems {
			return apperr.Validation(msg,
				fmt.Sprintf("%s: array has %d items, maximum is %d", fieldPath, len(list), *node.maxItems))
		}
	}
	if s, ok := value.(string); ok {
		count := utf8.RuneCountInString(s)
		if node.minLength != nil && count < *node.minLength {
			return apperr.Validation(msg,
				fmt.Sprintf("%s: string length %d is below minimum %d", fieldPath, count, *node.minLength))
		}
		if node.maxLength != nil && count > *node.maxLength {
			return apperr.Validation(msg,
				fmt.Sprintf("%s: string length %d exceeds maximum %d", fieldPath, count, *node.maxLength))
		}
	}
	if num, ok := value.(json.Number); ok {
		f, err := strconv.ParseFloat(string(num), 64)
		if err == nil && !math.IsNaN(f) && !math.IsInf(f, 0) {
			if node.minimum != nil && f < *node.minimum {
				return apperr.Validation(msg,
					fmt.Sprintf("%s: value %s is below minimum %v", fieldPath, num, *node.minimum))
			}
			if node.maximum != nil && f > *node.maximum {
				return apperr.Validation(msg,
					fmt.Sprintf("%s: value %s exceeds maximum %v", fieldPath, num, *node.maximum))
			}
		}
	}
	if node.hasEnum {
		matched := false
		for _, candidate := range node.enum {
			if jsonValuesEqual(candidate, value) {
				matched = true
				break
			}
		}
		if !matched {
			return apperr.Validation(msg, fieldPath+": value is not in enum")
		}
	}
	return nil
}

func matchesType(typ string, value any) bool {
	switch typ {
	case "null":
		return value == nil
	case "boolean":
		_, ok := value.(bool)
		return ok
	case "string":
		_, ok := value.(string)
		return ok
	case "array":
		_, ok := value.([]any)
		return ok
	case "object":
		_, ok := value.(map[string]any)
		return ok
	case "number":
		_, ok := value.(json.Number)
		return ok
	case "integer":
		num, ok := value.(json.Number)
		if !ok {
			return false
		}
		return isIntegralNumber(num)
	default:
		return false
	}
}

func isIntegralNumber(num json.Number) bool {
	if _, err := strconv.ParseInt(string(num), 10, 64); err == nil {
		return true
	}
	f, err := strconv.ParseFloat(string(num), 64)
	if err != nil || math.IsNaN(f) || math.IsInf(f, 0) {
		return false
	}
	return math.Trunc(f) == f
}

func formatTypes(types []string) string {
	if len(types) == 1 {
		return types[0]
	}
	return fmt.Sprintf("%v", types)
}

func jsonValuesEqual(a, b any) bool {
	switch av := a.(type) {
	case json.Number:
		bv, ok := b.(json.Number)
		if !ok {
			return false
		}
		af, aerr := strconv.ParseFloat(string(av), 64)
		bf, berr := strconv.ParseFloat(string(bv), 64)
		if aerr == nil && berr == nil {
			return af == bf
		}
		return string(av) == string(bv)
	case string:
		bv, ok := b.(string)
		return ok && av == bv
	case bool:
		bv, ok := b.(bool)
		return ok && av == bv
	case nil:
		return b == nil
	case []any:
		bv, ok := b.([]any)
		if !ok || len(av) != len(bv) {
			return false
		}
		for i := range av {
			if !jsonValuesEqual(av[i], bv[i]) {
				return false
			}
		}
		return true
	case map[string]any:
		bv, ok := b.(map[string]any)
		if !ok || len(av) != len(bv) {
			return false
		}
		for key, value := range av {
			other, exists := bv[key]
			if !exists || !jsonValuesEqual(value, other) {
				return false
			}
		}
		return true
	default:
		return reflect.DeepEqual(a, b)
	}
}
