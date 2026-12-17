package space

import (
	"context"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/config"
	"chronicles-decree/server/internal/defaults"
	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/party"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/scroll"
	vals "chronicles-decree/server/internal/values"
)

// connectionResolver is the single W5 connection precedence resolver used by
// generation admission, reply calls, and prompt previews. It reads chat sparse
// settings, effective profile values, and provider connection snapshots; it
// never writes state.
type connectionResolver struct {
	providers *provider.Manager
	chat      *chat.Manager
	party     *party.Manager
	profile   *config.ProfileConfig
	defs      *defaults.Manager
}

func newConnectionResolver(
	providers *provider.Manager,
	chatManager *chat.Manager,
	partyMgr *party.Manager,
	profile *config.ProfileConfig,
	defs *defaults.Manager,
) *connectionResolver {
	return &connectionResolver{
		providers: providers,
		chat:      chatManager,
		party:     partyMgr,
		profile:   profile,
		defs:      defs,
	}
}

func (r *connectionResolver) effectiveProfile(ctx context.Context) (map[string]any, error) {
	return effectiveProfileValues(ctx, r.profile, r.defs)
}

func (r *connectionResolver) resolveSnapshot(ctx context.Context, connID string) (provider.ConnectionSnapshot, scroll.ConnectionSnapshot, error) {
	snap, err := resolveProviderConnection(ctx, r.providers, connID)
	if err != nil {
		return provider.ConnectionSnapshot{}, scroll.ConnectionSnapshot{}, err
	}
	fallback, err := effectiveScrollFallback(ctx, r.profile, r.defs)
	if err != nil {
		return provider.ConnectionSnapshot{}, scroll.ConnectionSnapshot{}, err
	}
	sc, err := provider.ScrollConnectionSnapshot(snap, fallback)
	if err != nil {
		return provider.ConnectionSnapshot{}, scroll.ConnectionSnapshot{}, err
	}
	return snap, sc, nil
}

func connectionSettingString(values map[string]any, key string) string {
	if values == nil {
		return ""
	}
	s, _ := values[key].(string)
	return strings.TrimSpace(s)
}

func overrideConnectionString(overrides map[string]any, key string) string {
	if overrides == nil {
		return ""
	}
	s, _ := overrides[key].(string)
	return strings.TrimSpace(s)
}

func partyBehavior(snap provider.ConnectionSnapshot) (specialize bool, maxWindow int) {
	if snap.Party == nil {
		return false, 0
	}
	if v, ok := snap.Party["specialize"].(bool); ok {
		specialize = v
	}
	if raw, ok := snap.Party["max_window"]; ok && raw != nil {
		if n, ok := vals.IntValue(raw); ok && n > 0 {
			maxWindow = n
		}
	}
	return specialize, maxWindow
}

// effectiveChatConnectionID resolves the live chat connection override else
// the profile normal-chat capability role default (chat.connection_id). A
// missing value is returned empty; callers surface a typed not_configured
// error and never substitute another connection.
func effectiveChatConnectionID(settings map[string]any, effective map[string]any) string {
	if id := connectionSettingString(settings, chat.SettingConnectionID); id != "" {
		return id
	}
	return strings.TrimSpace(promptStringPath(effective, profileChatConnectionKey))
}

// resolve applies the frozen connection precedence for q.CallKind:
// member override/connection -> chat party response/generation override ->
// profile role connection -> effective chat connection (chat connection_id
// override else profile chat.connection_id), then selects the scroll profile
// (piggyback when identity matches and specialization is off, else short).
// Scene calls resolve chat connection_id override else profile chat.connection_id;
// both empty return typed not_configured (never a silent substitute).
func (r *connectionResolver) resolve(ctx context.Context, q generation.ConnectionQuery) (generation.ResolvedConnection, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if r == nil || r.providers == nil || r.chat == nil {
		return generation.ResolvedConnection{}, apperr.NotConfigured("connection resolver is not configured")
	}
	settings, err := r.chat.GetSettings(ctx, q.ChatID)
	if err != nil {
		return generation.ResolvedConnection{}, err
	}
	effective, err := r.effectiveProfile(ctx)
	if err != nil {
		return generation.ResolvedConnection{}, err
	}
	chatConnID := effectiveChatConnectionID(settings.Values, effective)

	switch q.CallKind {
	case generation.CallScene:
		if chatConnID == "" {
			return generation.ResolvedConnection{}, apperr.NotConfigured("normal chat connection is not configured")
		}
		snap, sc, err := r.resolveSnapshot(ctx, chatConnID)
		if err != nil {
			return generation.ResolvedConnection{}, err
		}
		return generation.ResolvedConnection{
			ConnectionID: chatConnID,
			Snapshot:     snap,
			Scroll:       sc,
			Profile:      scroll.ProfileScene,
		}, nil
	case generation.CallPartyMember, generation.CallPartyGroup,
		generation.CallUniverseIndividual, generation.CallUniverseGrouped, generation.CallUniverseUser:
	default:
		return generation.ResolvedConnection{}, apperr.Validation("invalid connection query", "unknown call kind")
	}

	var chatOverrideKey, rolePath, memberOverrideKey string
	switch q.CallKind {
	case generation.CallPartyMember:
		chatOverrideKey = party.SettingResponseConnectionID
		rolePath = "party.role.response_connection_id"
		memberOverrideKey = party.OverrideResponseConnectionID
	case generation.CallUniverseIndividual:
		chatOverrideKey = party.SettingGenerationConnectionID
		rolePath = "party.role.generation_connection_id"
		memberOverrideKey = party.OverrideGenerationConnectionID
	default:
		chatOverrideKey = party.SettingGenerationConnectionID
		rolePath = "party.role.generation_connection_id"
	}
	chatOverride := connectionSettingString(settings.Values, chatOverrideKey)
	roleConn := strings.TrimSpace(promptStringPath(effective, rolePath))
	memberConn := ""
	if memberOverrideKey != "" {
		memberConn = overrideConnectionString(q.MemberOverrides, memberOverrideKey)
		if memberConn == "" {
			memberConn = strings.TrimSpace(q.MemberConnectionID)
		}
	}
	resolvedID := party.ResolveConnection(party.ConnectionChoice{
		MemberConnectionID:    memberConn,
		ChatPartyConnectionID: chatOverride,
		RoleConnectionID:      roleConn,
		ChatConnectionID:      chatConnID,
	})
	if resolvedID == "" {
		return generation.ResolvedConnection{}, apperr.NotConfigured("party connection is not configured")
	}
	snap, sc, err := r.resolveSnapshot(ctx, resolvedID)
	if err != nil {
		return generation.ResolvedConnection{}, err
	}
	sameIdentity := false
	if chatConnID != "" {
		if chatConnID == resolvedID {
			sameIdentity = true
		} else if chatSnap, _, cerr := r.resolveSnapshot(ctx, chatConnID); cerr == nil &&
			chatSnap.ProviderIdentityKey != "" &&
			chatSnap.ProviderIdentityKey == snap.ProviderIdentityKey {
			sameIdentity = true
		}
	}
	specialize, maxWindow := partyBehavior(snap)
	piggyback := !specialize && sameIdentity && snap.ProviderIdentityKey != ""
	universe := q.CallKind == generation.CallUniverseIndividual ||
		q.CallKind == generation.CallUniverseGrouped ||
		q.CallKind == generation.CallUniverseUser
	var profile scroll.ProfileKind
	if universe {
		if piggyback {
			profile = scroll.ProfileUniverseParty
		} else {
			profile = scroll.ProfileUniverseShort
		}
	} else {
		if piggyback {
			profile = scroll.ProfilePartyPiggyback
		} else {
			profile = scroll.ProfilePartyShort
		}
	}
	grouping := scroll.Grouping("")
	if !piggyback {
		grouping = scroll.GroupingPartyRows
		if maxWindow > 0 && (sc.ContextSize == 0 || maxWindow < sc.ContextSize) {
			sc.ContextSize = maxWindow
		}
	}
	return generation.ResolvedConnection{
		ConnectionID: resolvedID,
		Snapshot:     snap,
		Scroll:       sc,
		Profile:      profile,
		Grouping:     grouping,
		MaxWindow:    maxWindow,
		Specialize:   specialize,
	}, nil
}
