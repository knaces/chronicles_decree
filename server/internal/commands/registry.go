package commands

import (
	"context"
	"fmt"
	"sort"
	"strings"
	"sync"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/script"
)

// Registry is the single command registry/parser/executor shared by the
// composer and generated commands. It is the sole owner of the reserved-name
// set: every registered command name and alias is reserved against quick-reply
// shortcuts.
type Registry struct {
	mu       sync.RWMutex
	commands map[string]Command
	aliases  map[string]string
	reserved map[string]bool
	order    []string
	data     DataExecutor
	actions  ActionQueue
	store    StoreExecutor

	expressions ExpressionExecutor
	music       MusicExecutor
	choices     ChoicesExecutor
}

// defaultRegistry backs the package-level ValidateShortcut wrapper for
// callers without a space registry.
var defaultRegistry = sync.OnceValue(NewRegistry)

// NewRegistry builds a registry with the built-in commands registered:
// /search, /roll (UI-local), /image (/img), /party (owner actions), /db,
// /store (extension records), /expression, /background, /scene, /choices, /if, /calc, and the generic-data aliases /summary and
// /lastreply. Every registered name and alias is reserved
// against quick-reply shortcuts.
func NewRegistry() *Registry {
	r := &Registry{
		commands: make(map[string]Command),
		aliases:  make(map[string]string),
		reserved: make(map[string]bool),
	}
	must := func(cmd Command) {
		if err := r.Register(cmd); err != nil {
			panic(fmt.Sprintf("commands: built-in %q: %v", cmd.Name, err))
		}
	}
	uiOnly := func(message string) func(context.Context, Invocation) (Result, error) {
		return func(_ context.Context, _ Invocation) (Result, error) {
			return Result{Kind: ResultUIOnly, Message: message}, nil
		}
	}
	submit := func(kind string) func(context.Context, Invocation) (Result, error) {
		return func(ctx context.Context, inv Invocation) (Result, error) {
			queue := r.actionQueue()
			if queue == nil {
				return Result{}, apperr.NotConfigured("/" + inv.Name + " requires the action queue")
			}
			return queue.SubmitAction(ctx, kind, inv)
		}
	}
	dbHandler := func(ctx context.Context, inv Invocation) (Result, error) {
		// "/db ext ..." is the /store grammar under the generic command.
		if target, rest := splitToken(inv.ArgText); strings.EqualFold(target, "ext") {
			return r.executeStore(ctx, rest, inv)
		}
		executor := r.dataExecutor()
		if executor == nil {
			return Result{}, apperr.NotConfigured("/db requires a data executor")
		}
		cmd, err := ParseDataCommand(inv.Args)
		if err != nil {
			return Result{}, err
		}
		if err := requireReplyRowForRelativeSelector(cmd, inv.Meta); err != nil {
			return Result{}, err
		}
		return executor.ExecuteData(ctx, cmd, inv)
	}
	allContexts := []Context{ContextComposer, ContextGenerated, ContextRule}

	must(Command{
		Name: "search", Summary: "UI-local chat search", Usage: "/search [text]",
		Contexts: []Context{ContextComposer},
		Handler:  uiOnly("search is handled in the UI"),
	})
	must(Command{
		Name: "roll", Summary: "UI-local dice roll", Usage: "/roll ...",
		Contexts: []Context{ContextComposer},
		Handler:  uiOnly("roll resolves to text in the UI before send"),
	})
	must(Command{
		Name: "image", Aliases: []string{"img"}, Summary: "Start an image action",
		Usage: "/image [scene|focus|raw] ...", Contexts: allContexts,
		Handler: submit("image"),
	})
	must(Command{
		Name: "party", Summary: "Start the party-block action", Usage: "/party",
		Contexts: allContexts, Handler: submit("party"),
	})
	must(Command{
		Name: "reword", Summary: "Word a reply anew, as another swipe",
		Usage: "/reword [turn=<id>] [<what to change>]", Contexts: allContexts,
		Handler: submit("reword"),
	})
	must(Command{
		Name: "db", Summary: "Generic data command on committed records",
		Usage:    "/db <scope> <target> <entry> [field] <value...> | /db ext <store command>",
		Contexts: allContexts, Handler: dbHandler,
	})
	must(Command{
		Name: "summary", Summary: "Write a turn's summary",
		Usage: "/summary <turnID> <text>", Contexts: allContexts,
		Handler: r.handleSummary,
	})
	must(Command{
		Name: "lastreply", Summary: "Write a committed reply's summary",
		Usage:    "/lastreply <identity> <text>",
		Contexts: []Context{ContextGenerated, ContextRule},
		Handler:  r.handleLastReply,
	})
	must(Command{
		Name: "expression", Summary: "Choose the feeling or picture a reply shows",
		Usage: "/expression [turn=<id>] <name>|<picture id or tags>|none", Contexts: allContexts,
		Handler: r.handleExpression,
	})
	must(Command{
		Name: "background", Summary: "Show a picture behind the chat",
		Usage: usageBackground, Contexts: allContexts, Handler: r.handleBackground,
	})
	must(Command{
		Name: "scene", Summary: "Show the place of the story behind the chat, with a new picture when there is none",
		Usage: usageScene, Contexts: allContexts, Handler: r.handleScene,
	})
	must(Command{
		Name: "music", Summary: "Choose the music by mood or track",
		Usage: usageMusic, Contexts: allContexts, Handler: r.handleMusic,
	})
	must(Command{
		Name: "choices", Summary: "Offer answers to choose from under a reply",
		Usage: usageChoices, Contexts: allContexts, Handler: r.handleChoices,
	})
	must(Command{
		Name: "if", Summary: "Run a command when a condition holds",
		Usage: "/if <condition> :: /<command> [;; /<next>] [:: /<other command>]", Contexts: allContexts,
		Handler: r.executeIf, RawArgs: true,
	})
	must(Command{
		Name: "calc", Summary: "Show the result of an expression",
		Usage: "/calc <expression>", Contexts: []Context{ContextComposer},
		Handler: r.executeCalc, RawArgs: true,
	})
	must(Command{
		Name: "store", Summary: "Read or mutate validated card extension records",
		Usage:    "/store <ext_uid> <namespace> <entry> get|delete | set [--rev <n>] <json>",
		Contexts: allContexts,
		Handler: func(ctx context.Context, inv Invocation) (Result, error) {
			return r.executeStore(ctx, inv.ArgText, inv)
		},
	})
	return r
}

// Register adds one command and its aliases. Names and aliases are normalized
// lowercase without a leading slash and become reserved names.
func (r *Registry) Register(cmd Command) error {
	name, err := normalizeCommandName(cmd.Name)
	if err != nil {
		return err
	}
	if cmd.Handler == nil {
		return apperr.Validation("invalid command", fmt.Sprintf("command %q is missing a handler", name))
	}
	aliases := make([]string, 0, len(cmd.Aliases))
	for _, raw := range cmd.Aliases {
		alias, err := normalizeCommandName(raw)
		if err != nil {
			return err
		}
		aliases = append(aliases, alias)
	}

	r.mu.Lock()
	defer r.mu.Unlock()
	if _, exists := r.commands[name]; exists {
		return apperr.Validation("duplicate command", fmt.Sprintf("command %q is already registered", name))
	}
	if _, exists := r.aliases[name]; exists {
		return apperr.Validation("duplicate command", fmt.Sprintf("command name %q conflicts with an alias", name))
	}
	seen := map[string]bool{name: true}
	for _, alias := range aliases {
		if seen[alias] {
			return apperr.Validation("duplicate command", fmt.Sprintf("alias %q is repeated", alias))
		}
		if _, exists := r.commands[alias]; exists {
			return apperr.Validation("duplicate command", fmt.Sprintf("alias %q conflicts with a command name", alias))
		}
		if _, exists := r.aliases[alias]; exists {
			return apperr.Validation("duplicate command", fmt.Sprintf("alias %q is already registered", alias))
		}
		seen[alias] = true
	}
	cmd.Name = name
	cmd.Aliases = aliases
	r.commands[name] = cmd
	r.order = append(r.order, name)
	r.reserved[name] = true
	for _, alias := range aliases {
		r.aliases[alias] = name
		r.reserved[alias] = true
	}
	return nil
}

func normalizeCommandName(raw string) (string, error) {
	name := strings.ToLower(strings.TrimPrefix(strings.TrimSpace(raw), "/"))
	if name == "" {
		return "", apperr.Validation("invalid command name", "command name is required")
	}
	if !validSlug(name) {
		return "", apperr.Validation("invalid command name",
			fmt.Sprintf("command name %q may contain only letters, digits, _ and -", raw))
	}
	return name, nil
}

// Aliases returns the registered alias names in sorted order.
func (r *Registry) Aliases() []string {
	r.mu.RLock()
	defer r.mu.RUnlock()
	out := make([]string, 0, len(r.aliases))
	for alias := range r.aliases {
		out = append(out, alias)
	}
	sort.Strings(out)
	return out
}

// ReservedNames returns every registered command name and alias unavailable
// to quick-reply shortcuts, sorted.
func (r *Registry) ReservedNames() []string {
	r.mu.RLock()
	defer r.mu.RUnlock()
	out := make([]string, 0, len(r.reserved))
	for name := range r.reserved {
		out = append(out, name)
	}
	sort.Strings(out)
	return out
}

// ValidateShortcut validates a quick-reply /shortcut: a leading slash, a
// non-empty name of letters/digits/_/-, no surrounding whitespace, and not a
// registered command name or alias. It returns a typed validation error on
// failure.
func (r *Registry) ValidateShortcut(shortcut string) error {
	name, err := validateShortcutSyntax(shortcut)
	if err != nil {
		return err
	}
	r.mu.RLock()
	reserved := r.reserved[strings.ToLower(name)]
	r.mu.RUnlock()
	if reserved {
		return apperr.Validation("invalid quick-reply shortcut", "shortcut is a reserved command name")
	}
	return nil
}

// ValidateShortcut validates a quick-reply /shortcut against a default
// registry (syntax plus built-in reserved names/aliases). It is a thin wrapper
// for callers without a space registry; space wiring passes its own
// Registry.ValidateShortcut.
func ValidateShortcut(shortcut string) error {
	return defaultRegistry().ValidateShortcut(shortcut)
}

func validateShortcutSyntax(shortcut string) (string, error) {
	trimmed := strings.TrimSpace(shortcut)
	if trimmed != shortcut {
		return "", apperr.Validation("invalid quick-reply shortcut", "shortcut must not have surrounding whitespace")
	}
	if !strings.HasPrefix(shortcut, "/") {
		return "", apperr.Validation("invalid quick-reply shortcut", "shortcut must start with /")
	}
	name := shortcut[1:]
	if name == "" {
		return "", apperr.Validation("invalid quick-reply shortcut", "shortcut name is required")
	}
	for _, r := range name {
		if !isNameRune(r) {
			return "", apperr.Validation("invalid quick-reply shortcut",
				"shortcut may contain only letters, digits, _ and -")
		}
	}
	return name, nil
}

// SetDataExecutor wires the committed-record data executor used by /db and
// its aliases.
func (r *Registry) SetDataExecutor(executor DataExecutor) {
	r.mu.Lock()
	r.data = executor
	r.mu.Unlock()
}

// SetActionQueue wires the owner-action queue used by /image, /party and /reword.
func (r *Registry) SetActionQueue(queue ActionQueue) {
	r.mu.Lock()
	r.actions = queue
	r.mu.Unlock()
}

// SetStoreExecutor wires the extension-store executor used by /store.
func (r *Registry) SetStoreExecutor(executor StoreExecutor) {
	r.mu.Lock()
	r.store = executor
	r.mu.Unlock()
}

func (r *Registry) storeExecutor() StoreExecutor {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return r.store
}

func (r *Registry) dataExecutor() DataExecutor {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return r.data
}

func (r *Registry) actionQueue() ActionQueue {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return r.actions
}

// Parse parses one command text. bool is false when the trimmed text does not
// start with "/" (not a command). Outer whitespace is trimmed; the command
// name is matched case-insensitively and aliases resolve to the canonical
// Name while Raw keeps the typed name. Unknown commands return a validation
// error along with the unresolved invocation (Name empty).
func (r *Registry) Parse(text string) (Invocation, bool, error) {
	trimmed := strings.TrimSpace(text)
	if !strings.HasPrefix(trimmed, "/") {
		return Invocation{}, false, nil
	}
	rawName, argText := splitCommandName(trimmed)
	if rawName == "" {
		return Invocation{}, true, apperr.Validation("invalid command", "command name is required")
	}
	lower := strings.ToLower(rawName)
	r.mu.RLock()
	canonical, ok := "", false
	if cmd, exists := r.commands[lower]; exists {
		canonical, ok = cmd.Name, true
	} else if name, exists := r.aliases[lower]; exists {
		if _, exists := r.commands[name]; exists {
			canonical, ok = name, true
		}
	}
	r.mu.RUnlock()
	if !ok {
		return Invocation{Raw: rawName, ArgText: argText}, true, apperr.Validation("unknown command",
			fmt.Sprintf("/%s is not a registered command", rawName))
	}
	return Invocation{
		Name:    canonical,
		Raw:     rawName,
		ArgText: argText,
		Args:    strings.Fields(argText),
	}, true, nil
}

// Execute parses and runs one command in meta's context. A name that is not
// registered may still be a store command declared by the chat's active card;
// registered names always win. It checks context
// membership (empty Contexts allows no context), runs Gate, then Handler.
// Handlers commit nothing directly and return typed errors. A chain
// "/command ;; /command" runs in order, each one seeing what the ones before it
// changed; the first error ends it. The result is that of the last command.
func (r *Registry) Execute(ctx context.Context, text string, meta RequestMeta) (Result, error) {
	for range maxChain {
		first, rest := script.Next(text)
		res, err := r.executeOne(ctx, first, meta)
		if err != nil || rest == "" {
			return res, err
		}
		text = rest
	}
	return Result{}, apperr.Validation("invalid command", "too many commands in one chain")
}

// maxChain bounds one chain of commands.
const maxChain = 32

func (r *Registry) executeOne(ctx context.Context, text string, meta RequestMeta) (Result, error) {
	inv, isCommand, err := r.Parse(text)
	if err != nil {
		if inv.Raw != "" {
			inv.Meta = meta
			if xerr := r.expandArgs(ctx, &inv); xerr != nil {
				return Result{}, xerr
			}
			if res, declared, derr := r.executeDeclared(ctx, inv); declared || derr != nil {
				return res, derr
			}
		}
		return Result{}, err
	}
	if !isCommand {
		return Result{}, apperr.Validation("not a command", "input does not start with /")
	}
	inv.Meta = meta
	r.mu.RLock()
	cmd, exists := r.commands[inv.Name]
	r.mu.RUnlock()
	if !exists {
		return Result{}, apperr.Validation("unknown command",
			fmt.Sprintf("/%s is not a registered command", inv.Raw))
	}
	if !contextAllowed(cmd.Contexts, meta.Context) {
		return Result{}, apperr.Forbidden(fmt.Sprintf("/%s is not available in context %q", cmd.Name, meta.Context))
	}
	if !cmd.RawArgs {
		if err := r.expandArgs(ctx, &inv); err != nil {
			return Result{}, err
		}
	}
	if cmd.Gate != nil {
		if err := cmd.Gate(inv); err != nil {
			return Result{}, err
		}
	}
	if cmd.Handler == nil {
		return Result{}, apperr.Validation("invalid command", fmt.Sprintf("/%s has no handler", cmd.Name))
	}
	return cmd.Handler(ctx, inv)
}

func contextAllowed(contexts []Context, current Context) bool {
	for _, candidate := range contexts {
		if candidate == current {
			return true
		}
	}
	return false
}
