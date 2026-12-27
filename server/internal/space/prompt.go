package space

import (
	"context"
	"errors"
	"log/slog"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/party"
	"chronicles-decree/server/internal/promptscope"
	"chronicles-decree/server/internal/regex"
	"chronicles-decree/server/internal/scroll"
	vals "chronicles-decree/server/internal/values"
)

// PromptLoreActivation summarizes which lore entries were baked, transient,
// appended, deferred, or dropped during one context preview pull, with the
// effective lore budget, used tokens, and lore warnings.
type PromptLoreActivation struct {
	Baked     []string `json:"baked"`
	Transient []string `json:"transient"`
	Appends   []string `json:"appends"`
	Deferred  []string `json:"deferred"`
	Dropped   []string `json:"dropped"`
	Budget    int      `json:"budget"`
	Used      int      `json:"used"`
	Warnings  []string `json:"warnings"`
}

// PromptContextPreview is the read-only effective prompt context for one chat:
// the scene preview payload metadata plus per-scope party/universe previews.
type PromptContextPreview struct {
	ChatID             string                    `json:"chat_id"`
	Blocks             []scroll.Block            `json:"blocks"`
	Main               []scroll.Block            `json:"main"`
	Budget             *scroll.BudgetReport      `json:"budget,omitempty"`
	LoreActivation     *PromptLoreActivation     `json:"lore_activation,omitempty"`
	PrefixHash         string                    `json:"prefix_hash"`
	PromptCacheKey     string                    `json:"prompt_cache_key"`
	PreviousResponseID string                    `json:"previous_response_id"`
	TokenEstimate      int                       `json:"token_estimate"`
	Warnings           []string                  `json:"warnings"`
	RebuildHint        *scroll.BudgetHint        `json:"rebuild_hint,omitempty"` // recent turns keep running out of room
	PartyPrompts       map[string]scroll.Payload `json:"party_prompts"`
}

// PromptPayloadPreviewOptions selects one preview pull window. Zero values
// inherit scroll/chat/profile behavior; a nil Main is continue-without-
// directive (scroll.ResolveMain treats a zero Main as MainContinue).
type PromptPayloadPreviewOptions struct {
	Profile      scroll.ProfileKind  `json:"profile,omitempty"`
	Surface      promptscope.Surface `json:"surface,omitempty"`
	Grouping     scroll.Grouping     `json:"grouping,omitempty"`
	ScopeID      string              `json:"scope_id,omitempty"`
	ConnectionID string              `json:"connection_id,omitempty"`
	Main         *scroll.Main        `json:"main,omitempty"`
}

// ScrollConnection resolves one profile connection and maps it to the scroll
// connection snapshot using the shared snapshot/scroll connection helper and
// the space's shipped scroll fallback. An empty connection id is not
// configured.
func (s *Space) ScrollConnection(ctx context.Context, connectionID string) (scroll.ConnectionSnapshot, error) {
	if s == nil || s.Providers == nil {
		return scroll.ConnectionSnapshot{}, apperr.Internal(errors.New("space: provider manager is not available"))
	}
	return resolveScrollConnection(ctx, s.Providers, s.Profile, s.defs, connectionID)
}

// PayloadPreview builds one read-only scroll payload preview. It resolves the
// chat's effective scene connection (live connection_id override else profile
// chat.connection_id default) when no explicit connection override is supplied,
// never calls a provider, and never mutates chat rows or scroll engine entry
// state. A missing connection yields typed not_configured.
func (s *Space) PayloadPreview(ctx context.Context, chatID string, opts PromptPayloadPreviewOptions) (scroll.Payload, error) {
	if s == nil || s.Scroll == nil || s.promptSource == nil || s.Chat == nil {
		return scroll.Payload{}, apperr.NotConfigured("scroll preview is not configured")
	}
	if ctx == nil {
		ctx = context.Background()
	}
	var main scroll.Main
	if opts.Main != nil {
		main = scroll.Main{
			Kind:    opts.Main.Kind,
			Text:    opts.Main.Text,
			TurnIDs: append([]string(nil), opts.Main.TurnIDs...),
		}
	}
	if err := scroll.ValidateWindow(scroll.Window{
		Profile: opts.Profile, Surface: opts.Surface, Grouping: opts.Grouping, Main: main,
	}); err != nil {
		return scroll.Payload{}, err
	}
	connID := strings.TrimSpace(opts.ConnectionID)
	var conn scroll.ConnectionSnapshot
	if connID == "" {
		if s.connectionResolver == nil {
			return scroll.Payload{}, apperr.NotConfigured("connection resolver is not configured")
		}
		resolved, err := s.connectionResolver.resolve(ctx, generation.ConnectionQuery{
			ChatID: chatID, CallKind: generation.CallScene,
		})
		if err != nil {
			return scroll.Payload{}, err
		}
		connID = resolved.ConnectionID
		conn = resolved.Scroll
	} else {
		var err error
		conn, err = s.ScrollConnection(ctx, connID)
		if err != nil {
			return scroll.Payload{}, err
		}
	}
	req := scroll.PullRequest{
		Window: scroll.Window{
			ChatID:   chatID,
			ConnID:   connID,
			Profile:  opts.Profile,
			Surface:  opts.Surface,
			Grouping: opts.Grouping,
			ScopeID:  opts.ScopeID,
			Main:     main,
		},
		Connection: conn,
		Preview:    true,
	}
	return s.Scroll.Preview(ctx, s.promptSource, req)
}

// DisplayTexts applies the chat's display rules to texts a client is about to
// show. Nothing is stored.
func (s *Space) DisplayTexts(ctx context.Context, chatID string, items []regex.DisplayText) ([]string, error) {
	if s == nil || s.promptSource == nil {
		return nil, apperr.NotConfigured("prompt source is not configured")
	}
	engine, characters, err := s.promptSource.DisplayRules(ctx, chatID)
	if err != nil {
		return nil, err
	}
	out := make([]string, len(items))
	for i, item := range items {
		speaker := ""
		if item.MemberID != "" || item.Target == regex.TargetShownUser {
			speaker = characters[item.MemberID]
		}
		out[i] = engine.For(speaker).ApplyDisplay(item.Text, item.Target)
	}
	return out, nil
}

// ContextPreview returns the read-only scene context preview for one chat plus
// bounded previews for active party and universe reaction scopes. It never
// mutates chat rows, config, or scroll engine entries and never calls a
// provider.
func (s *Space) ContextPreview(ctx context.Context, chatID string) (PromptContextPreview, error) {
	if s == nil || s.Scroll == nil || s.promptSource == nil || s.Chat == nil {
		return PromptContextPreview{}, apperr.NotConfigured("prompt context preview is not configured")
	}
	if ctx == nil {
		ctx = context.Background()
	}
	settings, err := s.Chat.GetSettings(ctx, chatID)
	if err != nil {
		return PromptContextPreview{}, err
	}
	if s.connectionResolver == nil {
		return PromptContextPreview{}, apperr.NotConfigured("connection resolver is not configured")
	}
	resolvedScene, err := s.connectionResolver.resolve(ctx, generation.ConnectionQuery{
		ChatID: chatID, CallKind: generation.CallScene,
	})
	if err != nil {
		return PromptContextPreview{}, err
	}
	connID := resolvedScene.ConnectionID
	conn := resolvedScene.Scroll
	payload, err := s.Scroll.Preview(ctx, s.promptSource, scroll.PullRequest{
		Window: scroll.Window{
			ChatID:  chatID,
			ConnID:  connID,
			Profile: scroll.ProfileScene,
			Main:    scroll.Main{},
		},
		Connection: conn,
		Preview:    true,
	})
	if err != nil {
		return PromptContextPreview{}, err
	}
	out := PromptContextPreview{
		ChatID:             chatID,
		Blocks:             vals.CloneSliceNonNil(payload.Blocks),
		Main:               vals.CloneSliceNonNil(payload.Main),
		Budget:             payload.Budget,
		LoreActivation:     promptLoreActivationFrom(payload.LoreActivation),
		PrefixHash:         payload.PrefixHash,
		PromptCacheKey:     payload.PromptCacheKey,
		PreviousResponseID: payload.PreviousResponseID,
		TokenEstimate:      payload.TotalTokens,
		Warnings:           vals.CloneSliceNonNil(payload.Warnings),
		PartyPrompts:       map[string]scroll.Payload{},
	}
	if s.Usage != nil {
		// The hint is a bonus: the preview stands without it.
		if out.RebuildHint, err = s.Usage.RebuildHint(ctx, chatID); err != nil {
			slog.Warn("prompt preview: rebuild hint not read", "chat", chatID, "error", err)
		}
	}
	partyPrompts, perr := s.partyPrompts(ctx, chatID, connID, conn, settings.Values)
	if perr != nil {
		return PromptContextPreview{}, perr
	}
	out.PartyPrompts = partyPrompts
	return out, nil
}

type previewSnapshotSource struct {
	snap scroll.Snapshot
}

func (s previewSnapshotSource) Snapshot(context.Context, string) (scroll.Snapshot, error) {
	return s.snap, nil
}

func partyTextForPreview(snap scroll.Snapshot, members []party.Member) string {
	names := make([]string, 0, len(members))
	for _, member := range members {
		name := strings.TrimSpace(member.Name)
		if name == "" && snap.Party.Names != nil {
			name = strings.TrimSpace(snap.Party.Names[member.ID])
		}
		if name != "" {
			names = append(names, name)
		}
	}
	return strings.Join(names, ", ")
}

// partyPrompts builds bounded read-only previews for active party scopes and
// universe reaction scopes through the same connection precedence resolver and
// profile selection as execution (4.4): member/chat override, profile role
// connection, then chat connection, selecting piggyback or short profiles.
// The resolver is required and its typed errors propagate; previews never fall
// back to the chat connection or a default profile on resolver failure. An
// explicit party.enabled=false chat setting disables all party prompts; an
// absent key inherits enabled for preview purposes. Missing party state yields
// an empty map, while real read, resolver, or preview errors propagate.
// Each preview scope decorates the snapshot with the same shared formatter as
// execution so member info/example, instruction append, piggyback post, and
// single/group selection match the live call shape.
func (s *Space) partyPrompts(
	ctx context.Context,
	chatID, connID string,
	conn scroll.ConnectionSnapshot,
	settings map[string]any,
) (map[string]scroll.Payload, error) {
	out := map[string]scroll.Payload{}
	if s.Party == nil {
		return out, nil
	}
	if enabled, ok := settings[party.SettingEnabled].(bool); ok && !enabled {
		return out, nil
	}
	state, err := s.Party.Get(ctx, chatID)
	if err != nil {
		if apperr.Is(err, apperr.CodeNotFound) {
			return out, nil
		}
		return nil, err
	}
	members := make(map[string]party.Member, len(state.Members))
	enabledMembers := make([]string, 0, len(state.Members))
	enabledList := make([]party.Member, 0, len(state.Members))
	for _, member := range state.Members {
		if member.Enabled {
			enabledMembers = append(enabledMembers, member.ID)
			enabledList = append(enabledList, member)
			members[member.ID] = member
		}
	}
	type previewScope struct {
		key             string
		scope           string
		profile         scroll.ProfileKind
		callKind        generation.CallKind
		memberConnID    string
		memberOverrides map[string]any
		kind            string
		grouped         bool
		members         []party.Member
	}
	memberScope := func(scope, memberID string, callKind generation.CallKind, fallback scroll.ProfileKind) previewScope {
		member := members[memberID]
		return previewScope{
			key: scope, scope: scope, profile: fallback, callKind: callKind,
			memberConnID: member.ConnectionID, memberOverrides: member.Overrides,
			members: []party.Member{member},
		}
	}
	universeMembers := enabledList
	partyMembers := enabledList
	targets := make([]previewScope, 0, len(enabledMembers)*2+2)
	if len(enabledMembers) > 0 {
		if strings.EqualFold(strings.TrimSpace(state.ResponseMode), party.ResponseGrouped) {
			targets = append(targets, previewScope{
				key: promptscope.ScopePartyGroup, scope: promptscope.ScopePartyGroup,
				profile: scroll.ProfilePartyPiggyback, callKind: generation.CallPartyGroup,
				kind: "party", grouped: true, members: partyMembers,
			})
		} else {
			for _, id := range enabledMembers {
				scope := promptscope.PartyScope(id)
				target := memberScope(scope, id, generation.CallPartyMember, scroll.ProfilePartyPiggyback)
				target.kind = "party"
				targets = append(targets, target)
			}
		}
	}
	reaction := strings.TrimSpace(state.UniverseReaction)
	if reaction != "" && !strings.EqualFold(reaction, party.UniverseReactionOff) {
		switch {
		case strings.EqualFold(reaction, party.UniverseReactionUser):
			targets = append(targets, previewScope{
				key: promptscope.ScopeUniverseUser, scope: promptscope.ScopeUniverseUser,
				profile: scroll.ProfileUniverseParty, callKind: generation.CallUniverseUser,
				kind: "universe",
			})
		case strings.EqualFold(reaction, party.UniverseReactionGrouped):
			if len(enabledMembers) > 0 {
				targets = append(targets, previewScope{
					key: promptscope.ScopeUniversePartyGroup, scope: promptscope.ScopeUniversePartyGroup,
					profile: scroll.ProfileUniverseParty, callKind: generation.CallUniverseGrouped,
					kind: "universe", grouped: true, members: universeMembers,
				})
			}
		case strings.EqualFold(reaction, party.UniverseReactionIndividual):
			for _, id := range enabledMembers {
				scope := promptscope.UniversePartyScope(id)
				target := memberScope(scope, id, generation.CallUniverseIndividual, scroll.ProfileUniverseParty)
				target.kind = "universe"
				targets = append(targets, target)
			}
		}
	}
	if len(targets) > 0 && s.connectionResolver == nil {
		return nil, apperr.NotConfigured("connection resolver is not configured")
	}
	baseSnap, err := s.promptSource.Snapshot(ctx, chatID)
	if err != nil {
		return nil, err
	}
	seen := make(map[string]bool, len(targets))
	for _, target := range targets {
		if seen[target.key] {
			continue
		}
		seen[target.key] = true
		if s.connectionResolver == nil {
			return nil, apperr.NotConfigured("connection resolver is not configured")
		}
		resolved, rerr := s.connectionResolver.resolve(ctx, generation.ConnectionQuery{
			ChatID:             chatID,
			CallKind:           target.callKind,
			MemberConnectionID: target.memberConnID,
			MemberOverrides:    target.memberOverrides,
		})
		if rerr != nil {
			return nil, rerr
		}
		targetConnID := resolved.ConnectionID
		if targetConnID == "" {
			targetConnID = connID
		}
		profile := resolved.Profile
		if profile == "" {
			profile = target.profile
		}
		profile = profile.Normalized()
		snap := baseSnap
		switch target.kind {
		case "party":
			sticky := false
			for _, m := range target.members {
				if m.TriggerMode == party.TriggerModeSticky {
					sticky = true
					break
				}
			}
			snap.PartyPrompts = generation.DecoratePartyPrompts(
				snap, target.members, target.grouped, sticky, profile == scroll.ProfilePartyPiggyback)
		case "universe":
			snap.PartyPrompts = generation.DecorateUniversePrompts(snap, target.members)
		}
		if target.kind != "" {
			snap.PartyText = partyTextForPreview(baseSnap, target.members)
		}
		payload, perr := s.Scroll.Preview(ctx, previewSnapshotSource{snap: snap}, scroll.PullRequest{
			Window: scroll.Window{
				ChatID:   chatID,
				ConnID:   targetConnID,
				Profile:  profile,
				Grouping: resolved.Grouping,
				ScopeID:  target.scope,
				Main:     scroll.Main{},
			},
			Connection: resolved.Scroll,
			Preview:    true,
		})
		if perr != nil {
			return nil, perr
		}
		out[target.key] = payload
	}
	return out, nil
}

func promptLoreActivationFrom(src *scroll.LoreActivation) *PromptLoreActivation {
	if src == nil {
		return nil
	}
	return &PromptLoreActivation{
		Baked:     vals.CloneSliceNonNil(src.Baked),
		Transient: vals.CloneSliceNonNil(src.Transient),
		Appends:   vals.CloneSliceNonNil(src.Appends),
		Deferred:  vals.CloneSliceNonNil(src.Deferred),
		Dropped:   vals.CloneSliceNonNil(src.Dropped),
		Budget:    src.Budget,
		Used:      src.Used,
		Warnings:  vals.CloneSliceNonNil(src.Warnings),
	}
}
