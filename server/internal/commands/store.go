package commands

import (
	"context"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"unicode/utf8"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/library"
)

// StoreAction is the /store command verb.
type StoreAction string

const (
	StoreActionGet    StoreAction = "get"
	StoreActionSet    StoreAction = "set"
	StoreActionDelete StoreAction = "delete"
)

// StoreCommand is one parsed /store invocation:
//
//	/store <ext_uid> <namespace> <entry> get
//	/store <ext_uid> <namespace> <entry> set [--rev <n>] <json>
//	/store <ext_uid> <namespace> <entry> delete [--rev <n>]
type StoreCommand struct {
	ExtUID           string
	Namespace        string
	Entry            string
	Action           StoreAction
	ExpectedRevision int64
	Value            json.RawMessage
}

// StoreExecutor executes a parsed /store command against committed extension
// records. Unset executors make /store return not_configured.
type StoreExecutor interface {
	ExecuteStore(ctx context.Context, cmd StoreCommand, inv Invocation) (Result, error)
}

const storeUsage = "usage: /store <ext_uid> <namespace> <entry> get|delete | set [--rev <n>] <json>"

// checkStoreTokenCap bounds one metadata token by the command text cap. The
// set value is not bounded here: extension store caps and the HTTP request body
// cap bound stored values.
func checkStoreTokenCap(label, token string) error {
	if utf8.RuneCountInString(token) > maxCommandTextRunes {
		return apperr.Validation("command argument is too long",
			fmt.Sprintf("%s maximum is %d characters", label, maxCommandTextRunes))
	}
	return nil
}

// ParseStoreCommand parses the single /store argument grammar. Outer text is
// trimmed; metadata tokens (ext_uid, namespace, entry, verb, --rev) are each
// capped by the command text cap while the set value text is preserved raw and
// bounded by the extension store caps. Set values must be one strict JSON value
// with no trailing data. --rev omitted maps to expectedRevision -1
// (unconditional).
func ParseStoreCommand(argText string) (StoreCommand, error) {
	rest := strings.TrimSpace(argText)
	nextToken := func() (string, bool) {
		rest = strings.TrimLeft(rest, " \t\r\n")
		if rest == "" {
			return "", false
		}
		idx := strings.IndexAny(rest, " \t\r\n")
		if idx < 0 {
			token := rest
			rest = ""
			return token, true
		}
		token := rest[:idx]
		rest = rest[idx:]
		return token, true
	}
	readToken := func(label string) (string, error) {
		token, ok := nextToken()
		if !ok {
			return "", apperr.Validation("invalid /store command", storeUsage)
		}
		if err := checkStoreTokenCap(label, token); err != nil {
			return "", err
		}
		return token, nil
	}
	extUID, err := readToken("ext_uid")
	if err != nil {
		return StoreCommand{}, err
	}
	namespace, err := readToken("namespace")
	if err != nil {
		return StoreCommand{}, err
	}
	entry, err := readToken("entry")
	if err != nil {
		return StoreCommand{}, err
	}
	rawAction, err := readToken("action")
	if err != nil {
		return StoreCommand{}, err
	}
	action := StoreAction(strings.ToLower(strings.TrimSpace(rawAction)))
	parseRev := func(token string) (int64, error) {
		if err := checkStoreTokenCap("--rev", token); err != nil {
			return 0, err
		}
		n, err := strconv.ParseInt(token, 10, 64)
		if err != nil {
			return 0, apperr.Validation("invalid /store --rev",
				fmt.Sprintf("revision %q must be an integer", token))
		}
		return n, nil
	}
	cmd := StoreCommand{
		ExtUID: strings.TrimSpace(extUID), Namespace: strings.TrimSpace(namespace),
		Entry: strings.TrimSpace(entry), Action: action, ExpectedRevision: -1,
	}
	switch action {
	case StoreActionGet:
		if strings.TrimSpace(rest) != "" {
			return StoreCommand{}, apperr.Validation("invalid /store command", "unexpected arguments after get")
		}
	case StoreActionDelete:
		rest = strings.TrimLeft(rest, " \t\r\n")
		if rest != "" {
			token, _ := nextToken()
			if token != "--rev" {
				return StoreCommand{}, apperr.Validation("invalid /store command", "unexpected arguments after delete")
			}
			revToken, ok := nextToken()
			if !ok {
				return StoreCommand{}, apperr.Validation("invalid /store --rev", "--rev requires an integer")
			}
			rev, err := parseRev(revToken)
			if err != nil {
				return StoreCommand{}, err
			}
			cmd.ExpectedRevision = rev
			if strings.TrimSpace(rest) != "" {
				return StoreCommand{}, apperr.Validation("invalid /store command", "unexpected arguments after --rev")
			}
		}
	case StoreActionSet:
		saved := rest
		trimmedRest := strings.TrimLeft(rest, " \t\r\n")
		rest = trimmedRest
		if token, ok := nextToken(); ok && token == "--rev" {
			revToken, ok := nextToken()
			if !ok {
				return StoreCommand{}, apperr.Validation("invalid /store --rev", "--rev requires an integer")
			}
			rev, err := parseRev(revToken)
			if err != nil {
				return StoreCommand{}, err
			}
			cmd.ExpectedRevision = rev
		} else {
			rest = saved
		}
		valueText := strings.TrimSpace(rest)
		if valueText == "" {
			return StoreCommand{}, apperr.Validation("invalid /store command", "set requires a JSON value")
		}
		if _, err := library.DecodeStrictJSONValue([]byte(valueText)); err != nil {
			return StoreCommand{}, apperr.Validation("invalid /store value", library.ErrorText(err))
		}
		cmd.Value = json.RawMessage(valueText)
	default:
		return StoreCommand{}, apperr.Validation("invalid /store command",
			fmt.Sprintf("action must be get, set, or delete, got %q", rawAction))
	}
	return cmd, nil
}
