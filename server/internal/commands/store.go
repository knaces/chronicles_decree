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
	"chronicles-decree/server/internal/pictures"
)

// StoreAction is the /store command verb.
type StoreAction string

const (
	StoreActionGet StoreAction = "get"
	StoreActionSet StoreAction = "set"
	// StoreActionUpdate replaces only the given fields of an object.
	StoreActionUpdate StoreAction = "update"
	// StoreActionAdd adds to a number, or adds and removes items of a list.
	StoreActionAdd    StoreAction = "add"
	StoreActionDelete StoreAction = "delete"
)

// StoreCommand is one parsed /store invocation:
//
//	/store <ext_uid> <namespace> <entry> get
//	/store <ext_uid> <namespace> <entry> set|update|add [--rev <n>] <json>
//	/store <ext_uid> <namespace> <entry> delete [--rev <n>]
type StoreCommand struct {
	ExtUID           string
	Namespace        string
	Entry            string
	Action           StoreAction
	ExpectedRevision int64
	Value            json.RawMessage
	// Declared names the card command that bound ExtUID and Namespace; empty
	// for /store. The executor applies that command's args_schema.
	Declared string
}

// StoreBinding is the extension namespace a card-declared command writes to.
type StoreBinding struct {
	ExtUID    string
	Namespace string
}

// StoreExecutor executes a parsed /store command against committed extension
// records. Unset executors make /store return not_configured.
type StoreExecutor interface {
	ExecuteStore(ctx context.Context, cmd StoreCommand, inv Invocation) (Result, error)
	// ResolveDeclared finds the command that the chat's cards declare under
	// name (case-insensitive). ok is false when no card command matches. Here
	// and below, what belongs to character comes first; "" is none.
	ResolveDeclared(ctx context.Context, chatID, character, name string) (binding StoreBinding, ok bool, err error)
	// StoreValues returns the chat's record values for expressions:
	// namespace -> entry -> value for the namespaces of the cards, and
	// "store" -> ext_uid -> namespace -> entry -> value for every record.
	StoreValues(ctx context.Context, chatID, character string) (map[string]any, error)
	// Galleries lists the galleries that expressions search for pictures.
	Galleries(ctx context.Context, chatID, character string) ([]pictures.Gallery, error)
}

func (r *Registry) executeStore(ctx context.Context, argText string, inv Invocation) (Result, error) {
	executor := r.storeExecutor()
	if executor == nil {
		return Result{}, apperr.NotConfigured("/" + inv.Name + " requires a store executor")
	}
	cmd, err := ParseStoreCommand(argText)
	if err != nil {
		return Result{}, err
	}
	return executor.ExecuteStore(ctx, cmd, inv)
}

// executeDeclared runs "/<name> <entry> get|set|update|add|delete ..." as the /store
// command of the namespace the active card binds name to. declared is false
// when the card has no such command.
func (r *Registry) executeDeclared(ctx context.Context, inv Invocation) (res Result, declared bool, err error) {
	executor := r.storeExecutor()
	if executor == nil || strings.TrimSpace(inv.Meta.ChatID) == "" {
		return Result{}, false, nil
	}
	binding, ok, err := executor.ResolveDeclared(ctx, inv.Meta.ChatID, inv.Meta.Character, inv.Raw)
	if err != nil || !ok {
		return Result{}, false, err
	}
	cmd, err := ParseStoreCommand(strconv.Quote(binding.ExtUID) + " " + binding.Namespace + " " + inv.ArgText)
	if err != nil {
		return Result{}, true, err
	}
	inv.Name = strings.ToLower(inv.Raw)
	inv.Args = strings.Fields(inv.ArgText)
	cmd.Declared = inv.Name
	res, err = executor.ExecuteStore(ctx, cmd, inv)
	return res, true, err
}

const storeUsage = "usage: /store <ext_uid> <namespace> <entry> get|delete | set|update|add [--rev <n>] <json>; quote a name with spaces"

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

// quotedEntry takes a leading name written as a JSON string, so a name
// can hold spaces. Anything else, such as a word that only starts with a quote,
// is left for the plain token reader.
func quotedEntry(rest *string) (string, bool) {
	text := strings.TrimLeft(*rest, " \t\r\n")
	if !strings.HasPrefix(text, `"`) {
		return "", false
	}
	var name string
	dec := json.NewDecoder(strings.NewReader(text))
	if err := dec.Decode(&name); err != nil {
		return "", false
	}
	after := text[dec.InputOffset():]
	if after != "" && !strings.ContainsAny(after[:1], " \t\r\n") {
		return "", false
	}
	*rest = after
	return name, true
}

// ParseStoreCommand parses the single /store argument grammar. An ext_uid or entry
// name with spaces is written in quotes, as a JSON string. Outer text is trimmed; metadata tokens (ext_uid, namespace, entry, verb, --rev) are each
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
	extUID, quoted := quotedEntry(&rest)
	var err error
	if quoted {
		err = checkStoreTokenCap("ext_uid", extUID)
	} else {
		extUID, err = readToken("ext_uid")
	}
	if err != nil {
		return StoreCommand{}, err
	}
	namespace, err := readToken("namespace")
	if err != nil {
		return StoreCommand{}, err
	}
	entry, quoted := quotedEntry(&rest)
	if quoted {
		err = checkStoreTokenCap("entry", entry)
	} else {
		entry, err = readToken("entry")
	}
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
	case StoreActionSet, StoreActionUpdate, StoreActionAdd:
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
			return StoreCommand{}, apperr.Validation("invalid /store command", string(action)+" requires a JSON value")
		}
		if _, err := library.DecodeStrictJSONValue([]byte(valueText)); err != nil {
			return StoreCommand{}, apperr.Validation("invalid /store value", library.ErrorText(err))
		}
		cmd.Value = json.RawMessage(valueText)
	default:
		return StoreCommand{}, apperr.Validation("invalid /store command",
			fmt.Sprintf("action must be get, set, update, add, or delete, got %q", rawAction))
	}
	return cmd, nil
}
