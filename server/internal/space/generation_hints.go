package space

import (
	"context"
	"strings"

	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/guided"
	"chronicles-decree/server/internal/provider"
)

// composeAdmissionHint builds the per-job-kind scheduler admission hint hook.
// Image and entity image jobs resolve their effective image connection
// (profile defaults + stored profile + chat sparse overrides, then action
// payload override) and its provider snapshot; guided card jobs delegate to
// the guided manager's connection resolution. No provider call or config
// re-parsing is performed; text actions return no hint and use the existing
// ConnectionResolver CallScene path in generation.
func composeAdmissionHint(providers *provider.Manager, imageSettings imageSettingsProvider, getGuided func() *guided.Manager) func(ctx context.Context, req generation.AdmissionHintRequest) (generation.AdmissionHint, error) {
	return func(ctx context.Context, req generation.AdmissionHintRequest) (generation.AdmissionHint, error) {
		if providers == nil {
			return generation.AdmissionHint{}, nil
		}
		switch req.Kind {
		case generation.KindImage, generation.KindEntityImage:
			connID := imageAdmissionConnectionID(ctx, req, imageSettings)
			if connID == "" {
				return generation.AdmissionHint{}, nil
			}
			snapshot, err := providers.ResolveConnection(ctx, connID)
			if err != nil {
				return generation.AdmissionHint{}, err
			}
			return hintFromSnapshot(snapshot), nil
		case generation.KindGuided:
			mgr := getGuided()
			if mgr == nil {
				return generation.AdmissionHint{}, nil
			}
			return mgr.ConnectionHint(ctx, req.Owner.Kind, req.ActionType, req.Payload)
		default:
			return generation.AdmissionHint{}, nil
		}
	}
}

func hintFromSnapshot(snapshot provider.ConnectionSnapshot) generation.AdmissionHint {
	hint := generation.AdmissionHint{
		PoolKey:        snapshot.ProviderIdentityKey,
		MaxConcurrency: snapshot.MaxConcurrency,
	}
	if snapshot.ID != "" {
		hint.ConnBucket = snapshot.ID
	} else {
		hint.ConnBucket = hint.PoolKey
	}
	return hint
}

// imageAdmissionConnectionID mirrors images effectiveConnectionID precedence:
// action/row override connection_id first (image payload field or
// image.regenerate overrides.connection_id), then effective image settings
// (profile defaults + stored profile + chat sparse overrides for chat owners).
func imageAdmissionConnectionID(ctx context.Context, req generation.AdmissionHintRequest, settings imageSettingsProvider) string {
	if req.Payload != nil {
		if s, ok := req.Payload["connection_id"].(string); ok {
			if trimmed := strings.TrimSpace(s); trimmed != "" {
				return trimmed
			}
		}
		if overrides, ok := req.Payload["overrides"].(map[string]any); ok {
			if s, ok := overrides["connection_id"].(string); ok {
				if trimmed := strings.TrimSpace(s); trimmed != "" {
					return trimmed
				}
			}
		}
	}
	chatID := ""
	switch req.Owner.Kind {
	case generation.OwnerChat:
		chatID = req.Owner.ID
	case generation.OwnerCharacter, generation.OwnerUniverse:
	default:
		return ""
	}
	effective, err := settings.EffectiveImageSettings(ctx, chatID)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(effective.ConnectionID)
}
