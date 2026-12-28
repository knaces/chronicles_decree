// Package commands owns the in-band deterministic control layer: one command
// parser/registry/executor shared by the composer and generated commands,
// the action tag registry with stream-gate hiding, and response transform
// orchestration. Commands commit nothing directly; handlers call owning
// managers/interfaces.
package commands

import (
	"context"

	"chronicles-decree/server/internal/regex"
)

// Context classifies where a command may run.
type Context string

const (
	// ContextComposer is a user slash command from the composer route.
	ContextComposer Context = "composer"
	// ContextGenerated is a command captured from model output.
	ContextGenerated Context = "generated"
	// ContextRule is a command emitted by a response regex rule or action.
	ContextRule Context = "rule"
)

// ResultKind classifies a command result for the caller/UI.
type ResultKind string

const (
	ResultRowChange    ResultKind = "row_change"
	ResultSummaryWrite ResultKind = "summary_write"
	ResultJobStart     ResultKind = "job_start"
	ResultToast        ResultKind = "toast"
	ResultUIOnly       ResultKind = "ui_only"
)

// Result is the small visible outcome of one executed command.
type Result struct {
	Kind    ResultKind     `json:"kind"`
	Message string         `json:"message,omitempty"`
	Data    map[string]any `json:"data,omitempty"`
}

// ReplyContext carries the generated message's owner/target identity for
// command macros and scoped writes. The user row is represented as "user".
// RowID is the committed row of that message; it is empty when the output was
// suppressed and no row was committed.
type ReplyContext struct {
	RowID string `json:"row_id,omitempty"`
	// AnchorRowID is the reply a suppressed section belongs to: its stored
	// values follow that row.
	AnchorRowID   string   `json:"-"`
	OwnerKind     string   `json:"owner_kind,omitempty"`
	OwnerMember   string   `json:"owner_member,omitempty"`
	TargetKind    string   `json:"target_kind,omitempty"`
	TargetMember  string   `json:"target_member,omitempty"`
	TargetMembers []string `json:"target_members,omitempty"`
}

// RequestMeta carries the caller context of one command invocation.
type RequestMeta struct {
	ChatID  string
	Context Context
	Reply   ReplyContext
	// Character is the id of the character whose rule gave the command; names of
	// stored values and declared commands mean its own first.
	Character string
	// OwnRule says a rule of the user's profile gave the command. What a card or
	// the model gave needs more permission (RequestMeta.ByUser).
	OwnRule bool
	// Unfinished says the reply was stopped or failed on the way.
	Unfinished bool
}

// ByUser reports whether the user typed the command or wrote the rule for it.
func (m RequestMeta) ByUser() bool { return m.Context == ContextComposer || m.OwnRule }

// GeneratedCommand is one command a reply carried. Character is set when it
// came from a character's rule.
type GeneratedCommand struct {
	Text      string
	Character string
	// OwnRule is set when it came from a rule of the user's profile.
	OwnRule bool
}

// Invocation is one parsed command ready for execution.
type Invocation struct {
	// Name is the canonical command name without the leading slash.
	Name string
	// Raw is the command name as typed (canonical or alias).
	Raw string
	// ArgText is the raw argument text after the command name.
	ArgText string
	// Args are whitespace-split argument tokens.
	Args []string
	// Meta carries caller context.
	Meta RequestMeta
}

// Command is one registered command. Every registered name and alias is
// reserved against quick-reply shortcuts by the registry.
type Command struct {
	Name     string
	Aliases  []string
	Summary  string
	Usage    string
	Contexts []Context
	// Gate returns a typed error when the command is denied in this context.
	Gate func(inv Invocation) error
	// Handler executes the command and returns a small result.
	Handler func(ctx context.Context, inv Invocation) (Result, error)
	// RawArgs leaves {{= expression }} in the arguments to the handler.
	RawArgs bool
}

// Scope is the generic data command scope.
type Scope string

const (
	ScopeApp  Scope = "app"
	ScopeUser Scope = "user"
	ScopeChat Scope = "chat"
)

// RowSelector addresses committed chat rows for the built-in turn target:
//   - TurnID: exact committed turn id
//   - Back: number of rows back from the newest committed row (0 = newest)
//   - Role / Origin: filters
//   - Owner: universe|user|party|<memberId>
//   - NewestReply: newest committed reply for Owner (lastreply alias)
type RowSelector struct {
	TurnID      string
	Back        *int
	Role        string
	Origin      string
	Owner       string
	NewestReply bool
}

// DataCommand is one parsed generic /db command:
//
//	/db <scope> <target> <entry> [field] <value...>
type DataCommand struct {
	Scope    Scope
	Target   string
	Entry    string
	Selector RowSelector
	Field    string
	HasField bool
	Value    string
}

// DataExecutor is supplied by the owning managers (chat manager,
// extension manager, registered prompts/entities). It only addresses
// committed records and never the uncommitted tail.
type DataExecutor interface {
	ExecuteData(ctx context.Context, cmd DataCommand, inv Invocation) (Result, error)
}

// ActionQueue is the owner-action queue seam used by /image, /party and /reword.
type ActionQueue interface {
	SubmitAction(ctx context.Context, kind string, inv Invocation) (Result, error)
}

// ActionRequest describes the generation that produced a reply.
type ActionRequest struct {
	ChatID string
	// Member is the party member id ("" for the main scene/user context).
	Member string
	// Main is true for the main scene reply; party/universe reactions set false.
	Main  bool
	Reply ReplyContext
}

// ActionTag is one registered reply block tag.
type ActionTag struct {
	// Tag is the block name as it appears in the reply (case-insensitive).
	Tag string
	// MainOnly limits the handler to main scene replies.
	MainOnly bool
	// NoStreamHide opts a registered tag out of stream-gate hiding; by
	// default every registered tag is hidden while streaming. Stored visible
	// text always strips registered tags.
	NoStreamHide bool
	// Commands marks bodies as command texts collected by the response
	// transform for post-commit execution (e.g. <db> action bodies).
	Commands bool
	// Command makes each body the arguments of this command.
	Command string
	// Inline marks a tag whose body is one short line: when the model leaves
	// it open, the tag and the rest of its line are dropped instead of shown.
	Inline bool
	// Tail marks a tag that closes the reply: when the model leaves it open,
	// its body is the rest of the text.
	Tail bool
	// Gate returns a typed error when the tag is denied for this request.
	Gate func(req ActionRequest) error
	// Parse converts block bodies into a handler payload. nil passes
	// []string bodies.
	Parse func(bodies []string) (any, error)
	// Apply runs the side effect after streaming. nil makes the action
	// strip-only.
	Apply func(ctx context.Context, req ActionRequest, payload any) error
}

// ActionBlock holds the non-empty bodies of one registered tag in reply order.
type ActionBlock struct {
	Tag    string   `json:"tag"`
	Bodies []string `json:"bodies"`
}

// ActionResult is one reply's extraction/transform outcome.
type ActionResult struct {
	// Visible is the final text with every registered tag removed.
	Visible string
	// Blocks holds matched registered tag bodies in registration order.
	Blocks []ActionBlock
	// Errors collects parse/handler failures; they never discard the reply.
	Errors []error
	// Retractions counts hidden spans retracted from already-streamed text.
	Retractions int
}

// ResponseInput is the input to response transform orchestration.
type ResponseInput struct {
	// Text is the raw generated text (or the current stream partial).
	Text string
	// Target is the response regex target (e.g. to_user_response).
	Target string
	// Final is true when the reply is finished; boundary rules only run then.
	Final bool
	// ExpandCommandMacros optionally expands command macros in captured
	// command texts (one pass).
	ExpandCommandMacros func(string) string
	// AllowBlockCommands filters block-sourced command bodies (for example a
	// <db> action body) before macro expansion. nil includes every block
	// command; regex-sourced command texts are never filtered.
	AllowBlockCommands func(tag string) bool
}

// ResponseOutput is the transformed reply.
type ResponseOutput struct {
	// Text is the visible text after registered action stripping and
	// response regex rewrites.
	Text string
	// Commands are command texts collected from response regex rules and
	// command action tags, in deterministic order; they execute after commit.
	Commands []GeneratedCommand
	// Blocks are registered action tag bodies for post-commit dispatch.
	Blocks []ActionBlock
	// Errors collects regex/action errors; they never fail the reply.
	Errors []error
	// Retractions counts hidden spans already streamed that the final pass
	// removed.
	Retractions int
}

// ResponseTransform couples the compiled response regex engine with the
// action tag registry for request-time streaming and final corrections.
type ResponseTransform struct {
	Regex   *regex.Engine
	Actions *ActionRegistry
}
