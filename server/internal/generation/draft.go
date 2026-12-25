package generation

// draft.go writes a draft of the user's next message. The text goes back to the
// window that asked, as the job's artifact; no row is ever written.

import (
	"context"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/promptscope"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/regex"
	"chronicles-decree/server/internal/scroll"
)

// draftArtifact is the artifact kind that carries DraftResult.
const draftArtifact = "draft"

// draftPayload is the chat draft action. Text is what the user has typed so
// far; it guides the draft.
type draftPayload struct {
	Text string `json:"text"`
}

// DraftResult is the artifact row of a finished draft.
type DraftResult struct {
	Text string `json:"text"`
}

type draftExecutor struct{ m *Manager }

// Run implements Executor. The call uses the scene connection and reuses the
// chat's cached prefix, but keeps its own scroll entry (ScopeDraft), so it
// never touches the state of the main reply's.
func (e draftExecutor) Run(ctx context.Context, job *JobHandle) (map[string]any, error) {
	m := e.m
	if m.scroll == nil || m.promptSource == nil || m.providers == nil {
		return nil, apperr.NotConfigured("reply pipeline is not configured")
	}
	var p draftPayload
	if err := decodePayloadMap(job.Payload(), &p); err != nil {
		return nil, err
	}
	chatID := job.Owner().ID
	resolved, err := m.resolveConnection(ctx, ConnectionQuery{ChatID: chatID, CallKind: CallScene})
	if err != nil {
		return nil, err
	}
	snap, err := m.promptSource.Snapshot(ctx, chatID)
	if err != nil {
		return nil, err
	}
	win := scroll.Window{
		ChatID:   chatID,
		ConnID:   resolved.ConnectionID,
		Surface:  promptscope.User,
		Grouping: resolved.Grouping,
		Profile:  scroll.ProfileDraft,
		ScopeID:  promptscope.ScopeDraft,
		Main:     scroll.Main{Kind: scroll.MainContinue, Text: draftInstruction(snap.DraftInstruction, p.Text)},
	}
	payload, err := m.scroll.Pull(ctx, snapshotSource{snap: snap}, scroll.PullRequest{Window: win, Connection: resolved.Scroll})
	if err != nil {
		return nil, err
	}
	engine := compileRules(snap)
	r := &replyRun{m: m, j: job.ref(), ctx: ctx, chatID: chatID}
	res := r.streamStageMessages(resolved, providerMessages(payload, buildRenderRules(snap, engine, "", regex.TargetUserMessage)),
		payload, nil, nil, provider.CallTag{Purpose: "draft"})
	if res.canceled {
		return nil, context.Canceled
	}
	if res.err != nil {
		return nil, res.err
	}
	// The response rules strip thinking and action blocks. Their commands never run.
	text := r.finalTransform(res.raw, engine, regex.TargetToUserResponse, commandMacroExpander(snap, ""), true).Text
	if text = withoutSpeaker(text, snapshotUser(snap)); text == "" {
		return nil, &apperr.Error{Code: apperr.CodeUpstream, Message: "model returned an empty draft"}
	}
	job.EmitArtifact(draftArtifact, DraftResult{Text: text})
	return map[string]any{}, nil
}

func draftInstruction(instruction, typed string) string {
	if typed = strings.TrimSpace(typed); typed != "" {
		typed = "[{{user}} has typed this so far. Follow it: keep what it says and write it out as the full message.]\n" + typed
	}
	return joinNonEmpty("\n\n", instruction, typed)
}

// withoutSpeaker drops the "Name:" label some models put before a line.
func withoutSpeaker(text, name string) string {
	text = strings.TrimSpace(text)
	if head, rest, ok := strings.Cut(text, ":"); ok && name != "" && strings.EqualFold(strings.Trim(head, "* "), name) {
		return strings.TrimSpace(strings.TrimLeft(rest, "*"))
	}
	return text
}
