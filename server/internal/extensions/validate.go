package extensions

import (
	"bytes"
	"encoding/json"
	"fmt"
	"regexp"
	"sort"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/promptscope"
)

var (
	extUIDPattern    = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)
	namespacePattern = regexp.MustCompile(`^[a-z][a-z0-9._-]{0,63}$`)
	fieldTypes       = map[string]bool{"string": true, "number": true, "integer": true, "boolean": true, "array": true, "object": true}
	definitionKeys   = keySet("ext_uid", "name", "title", "description", "namespaces", "commands", "init", "display", "surfaces", "prompt")
	namespaceKeys    = keySet("name", "label", "description", "section", "fields", "columns", "display", "schema")
	fieldKeys        = keySet("name", "type", "label", "description", "default")
	commandKeys      = keySet("name", "target", "description", "args_schema")
	promptKeys       = keySet("enabled", "order")
)

func keySet(keys ...string) map[string]bool {
	out := make(map[string]bool, len(keys))
	for _, key := range keys {
		out[key] = true
	}
	return out
}

func objectFields(raw json.RawMessage, path string) (map[string]json.RawMessage, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || trimmed[0] != '{' {
		return nil, apperr.Validation("invalid extension definition", path+": value must be a JSON object")
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(trimmed, &fields); err != nil {
		return nil, apperr.Validation("invalid extension definition", path+": "+err.Error())
	}
	if fields == nil {
		fields = map[string]json.RawMessage{}
	}
	return fields, nil
}

func arrayFields(raw json.RawMessage, path string) ([]json.RawMessage, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || trimmed[0] != '[' {
		return nil, apperr.Validation("invalid extension definition", path+": value must be a JSON array")
	}
	var list []json.RawMessage
	if err := json.Unmarshal(trimmed, &list); err != nil {
		return nil, apperr.Validation("invalid extension definition", path+": "+err.Error())
	}
	return list, nil
}

func rejectUnknownKeys(fields map[string]json.RawMessage, allowed map[string]bool, path string) error {
	keys := make([]string, 0, len(fields))
	for key := range fields {
		if !allowed[key] {
			keys = append(keys, key)
		}
	}
	if len(keys) == 0 {
		return nil
	}
	sort.Strings(keys)
	return apperr.Validation("invalid extension definition",
		fmt.Sprintf("%s: unknown field %q", path, keys[0]))
}

func parseJSONString(raw json.RawMessage, path string) (string, error) {
	decoded, err := library.DecodeStrictJSONValue(raw)
	if err != nil {
		return "", apperr.Validation("invalid extension definition", path+": "+library.ErrorText(err))
	}
	s, ok := decoded.(string)
	if !ok {
		return "", apperr.Validation("invalid extension definition", path+": must be a string")
	}
	return s, nil
}

func parseJSONInt(raw json.RawMessage, path string) (int, error) {
	decoded, err := library.DecodeStrictJSONValue(raw)
	if err != nil {
		return 0, apperr.Validation("invalid extension definition", path+": "+library.ErrorText(err))
	}
	num, ok := decoded.(json.Number)
	if !ok {
		return 0, apperr.Validation("invalid extension definition", path+": must be an integer")
	}
	n, err := num.Int64()
	if err != nil || int64(int(n)) != n {
		return 0, apperr.Validation("invalid extension definition", path+": must be an integer")
	}
	return int(n), nil
}

func optionalString(fields map[string]json.RawMessage, key, path string, dst *string) error {
	raw, ok := fields[key]
	if !ok {
		return nil
	}
	s, err := parseJSONString(raw, path+"."+key)
	if err != nil {
		return err
	}
	*dst = strings.TrimSpace(s)
	return nil
}

func validateJSONObject(raw json.RawMessage, path string) (json.RawMessage, error) {
	if _, err := objectFields(raw, path); err != nil {
		return nil, err
	}
	return append(json.RawMessage(nil), bytes.TrimSpace(raw)...), nil
}

func tooLarge(limit string, capValue int) error {
	return apperr.New(apperr.CodeExtensionTooLarge, "extension store limit exceeded",
		map[string]any{"limit": limit, "cap": capValue})
}

// ValidateDefinition strictly validates one card extension definition envelope
// using DefaultCaps. Unknown fields at any typed level, invalid patterns,
// unsupported schema keywords, invalid init values, and cap violations reject
// with typed errors.
func ValidateDefinition(raw json.RawMessage) (Definition, error) {
	return ValidateDefinitionWithCaps(raw, DefaultCaps())
}

// ValidateDefinitionWithCaps is ValidateDefinition with explicit caps; zero or
// negative cap fields fall back to DefaultCaps.
func ValidateDefinitionWithCaps(raw json.RawMessage, caps Caps) (Definition, error) {
	return validateDefinition(raw, normalizeCaps(caps))
}

func validateDefinition(raw json.RawMessage, caps Caps) (Definition, error) {
	fields, err := objectFields(raw, "extension")
	if err != nil {
		return Definition{}, err
	}
	if err := rejectUnknownKeys(fields, definitionKeys, "extension"); err != nil {
		return Definition{}, err
	}
	def := Definition{
		Init:    map[string]map[string]json.RawMessage{},
		Raw:     append(json.RawMessage(nil), bytes.TrimSpace(raw)...),
		Enabled: true,
	}
	uidRaw, ok := fields["ext_uid"]
	if !ok {
		return Definition{}, apperr.Validation("invalid extension definition", "extension.ext_uid is required")
	}
	uid, err := parseJSONString(uidRaw, "extension.ext_uid")
	if err != nil {
		return Definition{}, err
	}
	if !extUIDPattern.MatchString(uid) {
		return Definition{}, apperr.Validation("invalid extension definition",
			fmt.Sprintf("extension.ext_uid %q is invalid", uid))
	}
	def.ExtUID = uid
	for _, pair := range []struct {
		key string
		dst *string
	}{
		{"name", &def.Name}, {"title", &def.Title}, {"description", &def.Description},
	} {
		if err := optionalString(fields, pair.key, "extension", pair.dst); err != nil {
			return Definition{}, err
		}
	}

	namespaceNames := map[string]bool{}
	if rawNamespaces, ok := fields["namespaces"]; ok {
		list, err := arrayFields(rawNamespaces, "extension.namespaces")
		if err != nil {
			return Definition{}, err
		}
		for i, item := range list {
			nsPath := fmt.Sprintf("extension.namespaces[%d]", i)
			nsFields, err := objectFields(item, nsPath)
			if err != nil {
				return Definition{}, err
			}
			if err := rejectUnknownKeys(nsFields, namespaceKeys, nsPath); err != nil {
				return Definition{}, err
			}
			ns := Namespace{}
			nameRaw, ok := nsFields["name"]
			if !ok {
				return Definition{}, apperr.Validation("invalid extension definition", nsPath+".name is required")
			}
			name, err := parseJSONString(nameRaw, nsPath+".name")
			if err != nil {
				return Definition{}, err
			}
			if !namespacePattern.MatchString(name) {
				return Definition{}, apperr.Validation("invalid extension definition",
					fmt.Sprintf("%s.name %q is invalid", nsPath, name))
			}
			if namespaceNames[name] {
				return Definition{}, apperr.Validation("invalid extension definition",
					fmt.Sprintf("%s.name duplicates namespace %q", nsPath, name))
			}
			namespaceNames[name] = true
			ns.Name = name
			for _, pair := range []struct {
				key string
				dst *string
			}{
				{"label", &ns.Label}, {"description", &ns.Description}, {"section", &ns.Section},
			} {
				if err := optionalString(nsFields, pair.key, nsPath, pair.dst); err != nil {
					return Definition{}, err
				}
			}
			seenFields := map[string]bool{}
			if rawFields, ok := nsFields["fields"]; ok {
				fieldList, err := arrayFields(rawFields, nsPath+".fields")
				if err != nil {
					return Definition{}, err
				}
				for j, rawField := range fieldList {
					fieldPath := fmt.Sprintf("%s.fields[%d]", nsPath, j)
					fieldObj, err := objectFields(rawField, fieldPath)
					if err != nil {
						return Definition{}, err
					}
					if err := rejectUnknownKeys(fieldObj, fieldKeys, fieldPath); err != nil {
						return Definition{}, err
					}
					field := Field{}
					fnameRaw, ok := fieldObj["name"]
					if !ok {
						return Definition{}, apperr.Validation("invalid extension definition", fieldPath+".name is required")
					}
					fname, err := parseJSONString(fnameRaw, fieldPath+".name")
					if err != nil {
						return Definition{}, err
					}
					fname = strings.TrimSpace(fname)
					if fname == "" {
						return Definition{}, apperr.Validation("invalid extension definition", fieldPath+".name is required")
					}
					if seenFields[fname] {
						return Definition{}, apperr.Validation("invalid extension definition",
							fmt.Sprintf("%s.name duplicates field %q", fieldPath, fname))
					}
					seenFields[fname] = true
					field.Name = fname
					if rawType, ok := fieldObj["type"]; ok {
						ftype, err := parseJSONString(rawType, fieldPath+".type")
						if err != nil {
							return Definition{}, err
						}
						ftype = strings.TrimSpace(ftype)
						if !fieldTypes[ftype] {
							return Definition{}, apperr.Validation("invalid extension definition",
								fmt.Sprintf("%s.type %q is invalid", fieldPath, ftype))
						}
						field.Type = ftype
					}
					if err := optionalString(fieldObj, "label", fieldPath, &field.Label); err != nil {
						return Definition{}, err
					}
					if err := optionalString(fieldObj, "description", fieldPath, &field.Description); err != nil {
						return Definition{}, err
					}
					if rawDefault, ok := fieldObj["default"]; ok {
						if _, err := library.DecodeStrictJSONValue(rawDefault); err != nil {
							return Definition{}, apperr.Validation("invalid extension definition", fieldPath+".default: "+library.ErrorText(err))
						}
						field.Default = append(json.RawMessage(nil), bytes.TrimSpace(rawDefault)...)
					}
					ns.Fields = append(ns.Fields, field)
				}
			}
			if rawColumns, ok := nsFields["columns"]; ok {
				columns, err := parseStringArray(rawColumns, nsPath+".columns")
				if err != nil {
					return Definition{}, apperr.Validation("invalid extension definition", nsPath+".columns: "+library.ErrorText(err))
				}
				ns.Columns = make([]string, 0, len(columns))
				for _, column := range columns {
					column = strings.TrimSpace(column)
					if column == "" {
						return Definition{}, apperr.Validation("invalid extension definition", nsPath+".columns: column name must not be empty")
					}
					if !seenFields[column] {
						return Definition{}, apperr.Validation("invalid extension definition",
							fmt.Sprintf("%s.columns: column %q is not a declared field", nsPath, column))
					}
					ns.Columns = append(ns.Columns, column)
				}
			}
			if rawDisplay, ok := nsFields["display"]; ok {
				display, err := validateJSONObject(rawDisplay, nsPath+".display")
				if err != nil {
					return Definition{}, err
				}
				ns.Display = display
			}
			if rawSchema, ok := nsFields["schema"]; ok {
				trimmed := bytes.TrimSpace(rawSchema)
				if len(trimmed) == 0 || trimmed[0] != '{' {
					return Definition{}, apperr.Validation("invalid extension definition", nsPath+".schema: must be a JSON object")
				}
				node, err := parseSchema(trimmed, nsPath+".schema")
				if err != nil {
					return Definition{}, err
				}
				ns.schema = node
				ns.Schema = append(json.RawMessage(nil), trimmed...)
			}
			def.Namespaces = append(def.Namespaces, ns)
		}
	}

	if rawCommands, ok := fields["commands"]; ok {
		list, err := arrayFields(rawCommands, "extension.commands")
		if err != nil {
			return Definition{}, err
		}
		runnable := map[string]bool{}
		for i, item := range list {
			cmdPath := fmt.Sprintf("extension.commands[%d]", i)
			cmdFields, err := objectFields(item, cmdPath)
			if err != nil {
				return Definition{}, err
			}
			if err := rejectUnknownKeys(cmdFields, commandKeys, cmdPath); err != nil {
				return Definition{}, err
			}
			cmd := Command{}
			nameRaw, ok := cmdFields["name"]
			if !ok {
				return Definition{}, apperr.Validation("invalid extension definition", cmdPath+".name is required")
			}
			name, err := parseJSONString(nameRaw, cmdPath+".name")
			if err != nil {
				return Definition{}, err
			}
			name = strings.TrimSpace(name)
			if name == "" {
				return Definition{}, apperr.Validation("invalid extension definition", cmdPath+".name must not be blank")
			}
			cmd.Name = name
			if err := optionalString(cmdFields, "target", cmdPath, &cmd.Target); err != nil {
				return Definition{}, err
			}
			if cmd.Target != "" && !namespaceNames[cmd.Target] {
				return Definition{}, apperr.Validation("invalid extension definition",
					fmt.Sprintf("%s.target %q does not name a declared namespace", cmdPath, cmd.Target))
			}
			if cmd.Target != "" {
				if err := commands.ValidateShortcut("/" + cmd.Name); err != nil {
					return Definition{}, apperr.Validation("invalid extension definition",
						fmt.Sprintf("%s.name %q is reserved or not letters, digits, _ and -", cmdPath, cmd.Name))
				}
				key := strings.ToLower(cmd.Name)
				if runnable[key] {
					return Definition{}, apperr.Validation("invalid extension definition",
						fmt.Sprintf("%s.name duplicates command %q", cmdPath, cmd.Name))
				}
				runnable[key] = true
			}
			if err := optionalString(cmdFields, "description", cmdPath, &cmd.Description); err != nil {
				return Definition{}, err
			}
			if rawArgs, ok := cmdFields["args_schema"]; ok {
				node, err := parseSchema(rawArgs, cmdPath+".args_schema")
				if err != nil {
					return Definition{}, err
				}
				cmd.args = node
				cmd.ArgsSchema = append(json.RawMessage(nil), bytes.TrimSpace(rawArgs)...)
			}
			def.Commands = append(def.Commands, cmd)
		}
	}

	if rawInit, ok := fields["init"]; ok {
		nsMap, err := objectFields(rawInit, "extension.init")
		if err != nil {
			return Definition{}, err
		}
		nsNames := make([]string, 0, len(nsMap))
		for name := range nsMap {
			nsNames = append(nsNames, name)
		}
		sort.Strings(nsNames)
		extRows, extBytes := 0, 0
		for _, nsName := range nsNames {
			ns, exists := def.namespace(nsName)
			if !exists {
				return Definition{}, apperr.Validation("invalid extension definition",
					fmt.Sprintf("extension.init: namespace %q is not declared", nsName))
			}
			nsPath := "extension.init." + nsName
			entryMap, err := objectFields(nsMap[nsName], nsPath)
			if err != nil {
				return Definition{}, err
			}
			entries := make([]string, 0, len(entryMap))
			for entry := range entryMap {
				entries = append(entries, entry)
			}
			sort.Strings(entries)
			if len(entries) > 0 && def.Init[nsName] == nil {
				def.Init[nsName] = map[string]json.RawMessage{}
			}
			for _, rawEntry := range entries {
				entry := strings.TrimSpace(rawEntry)
				if entry == "" {
					return Definition{}, apperr.Validation("invalid extension definition", nsPath+": init entry id must not be empty")
				}
				if _, exists := def.Init[nsName][entry]; exists {
					return Definition{}, apperr.Validation("invalid extension definition",
						fmt.Sprintf("%s: duplicate init entry id %q", nsPath, entry))
				}
				entryPath := nsPath + "." + entry
				decoded, err := library.DecodeStrictJSONValue(entryMap[rawEntry])
				if err != nil {
					return Definition{}, apperr.Validation("invalid extension definition", entryPath+": "+library.ErrorText(err))
				}
				if err := validateValue(ns.schema, decoded, "invalid extension definition", entryPath); err != nil {
					return Definition{}, err
				}
				canonical, err := json.Marshal(decoded)
				if err != nil {
					return Definition{}, apperr.Internal(fmt.Errorf("extensions: canonicalize init value: %w", err))
				}
				rowBytes := len(canonical)
				if err := checkRowCap(caps, int64(rowBytes)); err != nil {
					return Definition{}, err
				}
				extRows++
				extBytes += rowBytes
				if err := checkUsageCaps(caps, int64(extRows), int64(extBytes), 0, 0); err != nil {
					return Definition{}, err
				}
				def.Init[nsName][entry] = json.RawMessage(canonical)
			}
		}
	}

	if rawDisplay, ok := fields["display"]; ok {
		display, err := validateJSONObject(rawDisplay, "extension.display")
		if err != nil {
			return Definition{}, err
		}
		def.Display = display
	}

	def.Surfaces = promptscope.All()
	if rawSurfaces, ok := fields["surfaces"]; ok {
		list, err := parseStringArray(rawSurfaces, "extension.surfaces")
		if err != nil {
			return Definition{}, apperr.Validation("invalid extension definition", "extension.surfaces: "+library.ErrorText(err))
		}
		normalized, err := promptscope.NormalizeStrings(list)
		if err != nil {
			return Definition{}, apperr.Validation("invalid extension definition", "extension.surfaces: "+library.ErrorText(err))
		}
		def.Surfaces = normalized
	}

	if rawPrompt, ok := fields["prompt"]; ok {
		promptFields, err := objectFields(rawPrompt, "extension.prompt")
		if err != nil {
			return Definition{}, err
		}
		if err := rejectUnknownKeys(promptFields, promptKeys, "extension.prompt"); err != nil {
			return Definition{}, err
		}
		if rawEnabled, ok := promptFields["enabled"]; ok {
			decoded, err := library.DecodeStrictJSONValue(rawEnabled)
			if err != nil {
				return Definition{}, apperr.Validation("invalid extension definition", "extension.prompt.enabled: "+library.ErrorText(err))
			}
			enabled, ok := decoded.(bool)
			if !ok {
				return Definition{}, apperr.Validation("invalid extension definition", "extension.prompt.enabled: must be a boolean")
			}
			def.Prompt.Enabled = &enabled
			def.Enabled = enabled
		}
		if rawOrder, ok := promptFields["order"]; ok {
			order, err := parseJSONInt(rawOrder, "extension.prompt.order")
			if err != nil {
				return Definition{}, err
			}
			def.Prompt.Order = order
		}
	}
	return def, nil
}

// ValidateDefinitions validates every card definition in order using
// DefaultCaps, rejects duplicate ext_uid values, and enforces chat-wide init
// row/byte caps.
func ValidateDefinitions(raws []json.RawMessage) ([]Definition, error) {
	return ValidateDefinitionsWithCaps(raws, DefaultCaps())
}

// ValidateDefinitionsWithCaps is ValidateDefinitions with explicit caps; zero
// or negative cap fields fall back to DefaultCaps.
func ValidateDefinitionsWithCaps(raws []json.RawMessage, caps Caps) ([]Definition, error) {
	caps = normalizeCaps(caps)
	defs := make([]Definition, 0, len(raws))
	seen := make(map[string]bool, len(raws))
	var totalRows, totalBytes int64
	for _, raw := range raws {
		def, err := validateDefinition(raw, caps)
		if err != nil {
			return nil, err
		}
		if seen[def.ExtUID] {
			return nil, apperr.Validation("invalid extension definition",
				fmt.Sprintf("duplicate extension definition ext_uid %q", def.ExtUID))
		}
		seen[def.ExtUID] = true
		for _, entries := range def.Init {
			for _, value := range entries {
				totalRows++
				totalBytes += int64(len(value))
				if err := checkUsageCaps(caps, 0, 0, totalRows, totalBytes); err != nil {
					return nil, err
				}
			}
		}
		defs = append(defs, def)
	}
	return defs, nil
}

// ValidDefinitions validates declared raw definitions in order using
// DefaultCaps and skips malformed entries so readers and display routes never
// break; duplicate ext_uid values keep the first valid definition.
func ValidDefinitions(raws []json.RawMessage) []Definition {
	return validDefinitionsWithCaps(raws, DefaultCaps())
}

func validDefinitionsWithCaps(raws []json.RawMessage, caps Caps) []Definition {
	caps = normalizeCaps(caps)
	defs := make([]Definition, 0, len(raws))
	seen := make(map[string]bool, len(raws))
	for _, raw := range raws {
		def, err := validateDefinition(raw, caps)
		if err != nil {
			continue
		}
		if seen[def.ExtUID] {
			continue
		}
		seen[def.ExtUID] = true
		defs = append(defs, def)
	}
	return defs
}
