package sillytavern

import (
	"encoding/json"
	"fmt"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/identity"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/lorebook"
	"chronicles-decree/server/internal/universe"
)

func cardString(m jsonObject, key string, warn *warningLog) string {
	value, present, valid := stringField(m, key)
	if present && !valid {
		warn.add(fmt.Sprintf("ignored non-string field %q", key))
		return ""
	}
	if !valid {
		return ""
	}
	return strings.TrimSpace(value)
}

func mapVersion(m jsonObject, warn *warningLog) string {
	raw, present, valid := stringField(m, "character_version")
	if present && !valid {
		warn.add("character_version is not a string; using 1.0")
		return "1.0"
	}
	trimmed := strings.TrimSpace(raw)
	if !present || trimmed == "" {
		return "1.0"
	}
	version, err := identity.NormalizeVersion(trimmed)
	if err != nil {
		warn.add(fmt.Sprintf("character_version %q is not dotted numeric; using 1.0", trimmed))
		return "1.0"
	}
	return version
}

func mapTags(m jsonObject, warn *warningLog) []string {
	raw, ok := m["tags"]
	if !ok || isNullRaw(raw) {
		return nil
	}
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || trimmed[0] != '[' {
		warn.add("tags is not an array; ignored")
		return nil
	}
	vals, nonStrings, malformed := decodeStringSlice(raw)
	if malformed {
		warn.add("tags is not an array; ignored")
		return nil
	}
	if nonStrings > 0 {
		warn.add("non-string tag ignored")
	}
	out := make([]string, 0, len(vals))
	for _, v := range vals {
		v = strings.TrimSpace(v)
		if v == "" {
			warn.add("blank tag ignored")
			continue
		}
		out = append(out, v)
	}
	return library.CleanTags(out)
}

func mapStringList(m jsonObject, key, label string, warn *warningLog) []string {
	raw, ok := m[key]
	if !ok || isNullRaw(raw) {
		return nil
	}
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || trimmed[0] != '[' {
		warn.add(fmt.Sprintf("%s is not an array; ignored", key))
		return nil
	}
	vals, nonStrings, malformed := decodeStringSlice(raw)
	if malformed {
		warn.add(fmt.Sprintf("%s is not an array; ignored", key))
		return nil
	}
	if nonStrings > 0 {
		warn.add(fmt.Sprintf("non-string %s ignored", label))
	}
	out := make([]string, 0, len(vals))
	for _, v := range vals {
		v = strings.TrimSpace(v)
		if v != "" {
			out = append(out, v)
		}
	}
	return out
}

// mapExtensions returns the card's character note (depth_prompt), the only
// extension that carries prompt text, and warns about any other content.
func mapExtensions(effective jsonObject, warn *warningLog) string {
	raw, ok := effective["extensions"]
	if !ok || !rawHasContent(raw) {
		return ""
	}
	extensions, err := decodeJSONObject(raw, "extensions")
	if err != nil {
		warn.add("extensions is not an object; ignored")
		return ""
	}
	note := ""
	for key, value := range extensions {
		if key == "depth_prompt" {
			if depth, err := decodeJSONObject(value, key); err == nil {
				note = mapMacros(cardString(depth, "prompt", warn), "{{self}}", warn)
			}
			continue
		}
		if rawHasContent(value) {
			warn.add("extensions other than depth_prompt not mapped")
		}
	}
	return note
}

func mapCard(effective jsonObject, source Source, target LorebookTarget, warn *warningLog) (Parsed, error) {
	nameRaw, present, valid := stringField(effective, "name")
	name := strings.TrimSpace(nameRaw)
	if !present || !valid || name == "" {
		return Parsed{}, apperr.Validation("SillyTavern card name is required", "name must be a non-blank string")
	}
	characterNote := mapExtensions(effective, warn)
	if source.Spec == "v3" {
		if raw, ok := effective["creation_date"]; ok && rawHasContent(raw) {
			warn.add("creation_date not mapped")
		}
		if raw, ok := effective["assets"]; ok && rawHasContent(raw) {
			warn.add("assets not mapped")
		}
	}
	creator := cardString(effective, "creator", warn)
	version := mapVersion(effective, warn)
	tags := mapTags(effective, warn)
	data := universe.CardData{
		Note:    cardString(effective, "creator_notes", warn),
		Example: mapExample(cardString(effective, "mes_example", warn), warn),
	}

	description := cardString(effective, "description", warn)
	personality := cardString(effective, "personality", warn)
	parts := make([]string, 0, 2)
	if description != "" {
		parts = append(parts, description)
	}
	if personality != "" {
		parts = append(parts, personality)
	}
	if len(parts) > 0 {
		data.Instructions = append(data.Instructions, universe.InstructionSet{
			Name: "character", Instructions: mapMacros(strings.Join(parts, "\n\n"), "{{self}}", warn),
			DefaultToggle: true, Required: true,
		})
	}
	if systemPrompt := mapMacros(cardString(effective, "system_prompt", warn), "{{self}}", warn); systemPrompt != "" {
		data.Instructions = append(data.Instructions, universe.InstructionSet{
			Name: "system_prompt", Instructions: systemPrompt, DefaultToggle: true,
		})
	}
	if postHistory := mapMacros(cardString(effective, "post_history_instructions", warn), "{{self}}", warn); postHistory != "" {
		data.PostInstructions = append(data.PostInstructions, universe.InstructionSet{
			Name: "post_history", Instructions: postHistory, DefaultToggle: true,
		})
	}
	if characterNote != "" {
		data.PostInstructions = append(data.PostInstructions, universe.InstructionSet{
			Name: "character_note", Instructions: characterNote, DefaultToggle: true,
		})
	}

	scenario := mapMacros(cardString(effective, "scenario", warn), "{{self}}", warn)
	greetings := make([]string, 0, 3)
	if first := mapMacros(cardString(effective, "first_mes", warn), "{{universe}}", warn); first != "" {
		greetings = append(greetings, first)
	}
	alternates := mapStringList(effective, "alternate_greetings", "alternate greeting", warn)
	greetings = append(greetings, mapGreetings(alternates, warn)...)
	groupOnly := mapStringList(effective, "group_only_greetings", "group_only greeting", warn)
	if len(groupOnly) > 0 {
		warn.add("group_only_greetings appended to default scenario greetings")
		greetings = append(greetings, mapGreetings(groupOnly, warn)...)
	}
	if scenario != "" || len(greetings) > 0 {
		data.Scenarios = append(data.Scenarios, universe.Scenario{
			Name: "default", Instruction: scenario, Greetings: greetings,
		})
	}

	var lorebookItem *lorebook.BundleItem
	if rawBook, ok := effective["character_book"]; ok && !isNullRaw(rawBook) {
		embedded, bundle, err := mapCharacterBook(rawBook, name, target, warn)
		if err != nil {
			return Parsed{}, err
		}
		if len(embedded) > 0 {
			data.Lorebook = embedded
		}
		lorebookItem = bundle
	}
	input := &universe.CardInput{
		Name: name, CreatedBy: creator, Version: version, Tags: tags, Data: data,
	}
	return Parsed{
		Source: source, DisplayName: name, Universe: input, Lorebook: lorebookItem,
		Warnings: warn.slice(),
	}, nil
}

// bookNote is the description of a SillyTavern lorebook, which no prompt gets.
func bookNote(book map[string]json.RawMessage) string {
	note, _, _ := stringField(book, "description")
	return strings.TrimSpace(note)
}

func mapCharacterBook(raw json.RawMessage, cardDisplay string, target LorebookTarget, warn *warningLog) ([]universe.LoreEntry, *lorebook.BundleItem, error) {
	book, err := decodeJSONObject(raw, "character_book")
	if err != nil {
		warn.add("character_book is not an object; ignored")
		warn.add("lorebook has no importable entries")
		return nil, nil, nil
	}
	bookName := ""
	if value, present, valid := stringField(book, "name"); present && valid {
		bookName = strings.TrimSpace(value)
	}
	if bookName == "" {
		bookName = cardDisplay + " Lorebook"
	}
	var rawEntries []loreEntryRaw
	if entriesRaw, ok := book["entries"]; ok && !isNullRaw(entriesRaw) {
		collected, malformed := collectLoreEntries(entriesRaw)
		if malformed {
			warn.add("character_book entries are invalid; ignored")
		} else {
			rawEntries = collected
		}
	}
	names := loreMacros{textChar: "{{self}}", keyChar: "{{self}}"}
	if target == LorebookUser {
		// {{self}} stays literal in user books; keywords there expand nothing.
		names = loreMacros{textChar: "{{universe}}", keyChar: cardDisplay}
	}
	mapped, err := mapLoreEntries(rawEntries, names, warn)
	if err != nil {
		return nil, nil, err
	}
	if len(mapped) == 0 {
		warn.add("lorebook has no importable entries")
		return nil, nil, nil
	}
	entryInputs := make([]lorebook.EntryInput, len(mapped))
	embedded := make([]universe.LoreEntry, len(mapped))
	for i, entry := range mapped {
		pos := entry.Position
		entryInputs[i] = lorebook.EntryInput{Key: entry.Key, Position: &pos, Spec: entry.Spec}
		embedded[i] = universe.LoreEntry{Key: entry.Key, Position: entry.Position, Spec: entry.Spec}
	}
	switch target {
	case LorebookEmbedded:
		return embedded, nil, nil
	case LorebookUser:
		return nil, &lorebook.BundleItem{Name: bookName, Note: bookNote(book), Entries: entryInputs}, nil
	case LorebookNone:
		warn.add("character_book dropped because lorebook target is none")
		return nil, nil, nil
	default:
		return nil, nil, apperr.Validation("invalid lorebook target", fmt.Sprintf("lorebook target %q is not supported", target))
	}
}

func mapWorldInfo(doc jsonObject, source Source, opts Options, warn *warningLog) (Parsed, error) {
	name := cardString(doc, "name", warn)
	var original jsonObject
	if raw, ok := doc["originalData"]; ok && !isNullRaw(raw) {
		obj, err := decodeJSONObject(raw, "originalData")
		if err != nil {
			warn.add("originalData is not an object; ignored")
		} else {
			original = obj
		}
	}
	if name == "" && original != nil {
		name = cardString(original, "name", warn)
	}
	if name == "" {
		name = strings.TrimSpace(opts.NameHint)
	}
	if name == "" {
		name = "Imported Lorebook"
	}
	var entriesRaw json.RawMessage
	haveEntries := false
	if raw, ok := doc["entries"]; ok && !isNullRaw(raw) {
		entriesRaw, haveEntries = raw, true
	} else if original != nil {
		if raw, ok := original["entries"]; ok && !isNullRaw(raw) {
			entriesRaw, haveEntries = raw, true
		}
	}
	var rawEntries []loreEntryRaw
	if haveEntries {
		collected, malformed := collectLoreEntries(entriesRaw)
		if malformed {
			warn.add("world-info entries are invalid; ignored")
		} else {
			rawEntries = collected
		}
	}
	mapped, err := mapLoreEntries(rawEntries, loreMacros{textChar: "{{universe}}"}, warn)
	if err != nil {
		return Parsed{}, err
	}
	var book *lorebook.BundleItem
	if len(mapped) == 0 {
		warn.add("lorebook has no importable entries")
	} else {
		entries := make([]lorebook.EntryInput, len(mapped))
		for i, entry := range mapped {
			pos := entry.Position
			entries[i] = lorebook.EntryInput{Key: entry.Key, Position: &pos, Spec: entry.Spec}
		}
		book = &lorebook.BundleItem{Name: name, Note: bookNote(doc), Entries: entries}
	}
	return Parsed{
		Source: source, DisplayName: name, Lorebook: book, Warnings: warn.slice(),
	}, nil
}
