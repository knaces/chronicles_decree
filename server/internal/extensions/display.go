package extensions

import (
	"encoding/json"
	"fmt"
	"slices"
	"sort"
	"strings"
	"unicode/utf8"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/library"
)

// A namespace's display says how a client shows its records: which of a fixed
// set of views, which numbers are meters, and which buttons put a text into the
// message box. It is data from a card, so it has no markup and nothing to run.

var (
	displayViews = []string{"cards", "table", "hidden"}
	displayKeys  = keySet("view", "meters", "actions")
	meterKeys    = keySet("max")
	actionKeys   = keySet("label", "text")
)

const (
	maxActions    = 6
	maxLabelRunes = 40
	maxTextRunes  = 500
)

func displayError(path, format string, args ...any) error {
	return apperr.Validation("invalid extension definition", path+": "+fmt.Sprintf(format, args...))
}

// validateDisplay checks a namespace display against the fields it declares.
func validateDisplay(raw json.RawMessage, path string, fields map[string]bool) error {
	display, err := objectFields(raw, path)
	if err != nil {
		return err
	}
	if err := rejectUnknownKeys(display, displayKeys, path); err != nil {
		return err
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
	if rawMeters, ok := display["meters"]; ok {
		if err := validateMeters(rawMeters, path+".meters", fields); err != nil {
			return err
		}
	}
	if rawActions, ok := display["actions"]; ok {
		return validateActions(rawActions, path+".actions")
	}
	return nil
}

// validateMeters checks {field: {"max": number above 0 | field}}.
func validateMeters(raw json.RawMessage, path string, fields map[string]bool) error {
	meters, err := objectFields(raw, path)
	if err != nil {
		return err
	}
	names := make([]string, 0, len(meters))
	for name := range meters {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		at := path + "." + name
		if !fields[name] {
			return displayError(at, "does not name a declared field")
		}
		meter, err := objectFields(meters[name], at)
		if err != nil {
			return err
		}
		if err := rejectUnknownKeys(meter, meterKeys, at); err != nil {
			return err
		}
		limit, err := library.DecodeStrictJSONValue(meter["max"])
		if err != nil {
			return displayError(at+".max", "is required")
		}
		switch limit := limit.(type) {
		case string:
			if !fields[limit] {
				return displayError(at+".max", "%q does not name a declared field", limit)
			}
		case json.Number:
			if n, err := limit.Float64(); err != nil || n <= 0 {
				return displayError(at+".max", "must be above 0")
			}
		default:
			return displayError(at+".max", "must be a number or a field name")
		}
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
