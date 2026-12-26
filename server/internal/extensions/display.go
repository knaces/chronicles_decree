package extensions

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"unicode/utf8"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/library"
)

// A card lists its displays: each names the namespace it shows, whether it is
// open by default, which of a fixed set of views and fields it uses, and which
// buttons put a text into the message box. It is data from a card, so there is
// nothing to run. It may bring its own layout (layout.go).

var (
	displayViews = []string{"cards", "table"}
	displayKeys  = keySet("name", "data", "label", "show", "view", "fields", "actions", "layout")
	actionKeys   = keySet("label", "text")
)

const (
	maxDisplays   = 16
	maxActions    = 6
	maxLabelRunes = 40
	maxTextRunes  = 500
)

func displayError(path, format string, args ...any) error {
	return apperr.Validation("invalid extension definition", path+": "+fmt.Sprintf(format, args...))
}

// validateDisplays checks the display list against the declared namespaces.
func validateDisplays(raw json.RawMessage, path string, namespaces []Namespace) error {
	items, err := arrayFields(raw, path)
	if err != nil {
		return err
	}
	if len(items) > maxDisplays {
		return displayError(path, "at most %d displays", maxDisplays)
	}
	names := map[string]bool{}
	for i, item := range items {
		at := fmt.Sprintf("%s[%d]", path, i)
		display, err := objectFields(item, at)
		if err != nil {
			return err
		}
		if err := rejectUnknownKeys(display, displayKeys, at); err != nil {
			return err
		}
		var name, data, label string
		for key, dst := range map[string]*string{"name": &name, "data": &data, "label": &label} {
			if err := optionalString(display, key, at, dst); err != nil {
				return err
			}
		}
		if !namespacePattern.MatchString(name) {
			return displayError(at+".name", "%q is not a valid name", name)
		}
		if names[name] {
			return displayError(at+".name", "duplicates display %q", name)
		}
		names[name] = true
		of := slices.IndexFunc(namespaces, func(ns Namespace) bool { return ns.Name == data })
		if of < 0 {
			return displayError(at+".data", "%q is not a declared namespace", data)
		}
		if err := validateDisplay(display, at, namespaces[of]); err != nil {
			return err
		}
	}
	return nil
}

func validateDisplay(display map[string]json.RawMessage, path string, ns Namespace) error {
	fields := map[string]bool{}
	for _, field := range ns.Fields {
		fields[field.Name] = true
	}
	if rawShow, ok := display["show"]; ok {
		var show *bool
		if err := json.Unmarshal(rawShow, &show); err != nil || show == nil {
			return displayError(path+".show", "must be true or false")
		}
	}
	if rawView, ok := display["view"]; ok {
		view, err := parseJSONString(rawView, path+".view")
		if err != nil {
			return err
		}
		if !slices.Contains(displayViews, view) {
			return displayError(path+".view", "must be one of %s", strings.Join(displayViews, ", "))
		}
	}
	if rawFields, ok := display["fields"]; ok {
		shown, err := parseStringArray(rawFields, path+".fields")
		if err != nil {
			return displayError(path+".fields", "%s", library.ErrorText(err))
		}
		for _, name := range shown {
			if !fields[name] {
				return displayError(path+".fields", "%q does not name a declared field", name)
			}
		}
	}
	// A mistake inside a layout does not refuse the card: the display falls back
	// to the plain list and says what is wrong.
	var layout string
	if err := optionalString(display, "layout", path, &layout); err != nil {
		return err
	}
	if len(layout) > maxLayoutBytes {
		return displayError(path+".layout", "longer than %d bytes", maxLayoutBytes)
	}
	if rawActions, ok := display["actions"]; ok {
		return validateActions(rawActions, path+".actions")
	}
	return nil
}

func validateActions(raw json.RawMessage, path string) error {
	actions, err := arrayFields(raw, path)
	if err != nil {
		return err
	}
	if len(actions) > maxActions {
		return displayError(path, "at most %d actions", maxActions)
	}
	for i, item := range actions {
		at := fmt.Sprintf("%s[%d]", path, i)
		action, err := objectFields(item, at)
		if err != nil {
			return err
		}
		if err := rejectUnknownKeys(action, actionKeys, at); err != nil {
			return err
		}
		for _, part := range []struct {
			key string
			max int
		}{{"label", maxLabelRunes}, {"text", maxTextRunes}} {
			var text string
			if err := optionalString(action, part.key, at, &text); err != nil {
				return err
			}
			if text == "" || utf8.RuneCountInString(text) > part.max {
				return displayError(at+"."+part.key, "must have 1 to %d characters", part.max)
			}
		}
	}
	return nil
}
