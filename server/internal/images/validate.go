package images

import (
	"context"
	"errors"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/storage"
	vals "chronicles-decree/server/internal/values"
)

func (m *Manager) effectiveSettings(ctx context.Context, chatID string) (ImageSettings, error) {
	if m == nil || m.deps.Settings == nil {
		return ImageSettings{}, apperr.NotConfigured("image settings provider is not configured")
	}
	return m.deps.Settings.EffectiveImageSettings(ctx, chatID)
}

func (m *Manager) resolveImageConnection(ctx context.Context, connectionID string) (provider.ConnectionSnapshot, error) {
	id := strings.TrimSpace(connectionID)
	if id == "" {
		return provider.ConnectionSnapshot{}, apperr.NotConfigured("image connection is not configured")
	}
	if m == nil || m.deps.ResolveConnection == nil {
		return provider.ConnectionSnapshot{}, apperr.NotConfigured("image connection resolver is not configured")
	}
	snap, err := m.deps.ResolveConnection(ctx, id)
	if err != nil {
		return provider.ConnectionSnapshot{}, err
	}
	if _, err := provider.ImageBackendFor(snap); err != nil {
		return provider.ConnectionSnapshot{}, err
	}
	return snap, nil
}

func effectiveConnectionID(actionID, settingID string) string {
	if id := strings.TrimSpace(actionID); id != "" {
		return id
	}
	return strings.TrimSpace(settingID)
}

// ValidateAction implements generation.Options.ValidateAction for chat and
// entity image actions. It performs quick read-only validation: payload
// strictness/ranges, target existence (anchor row, variant source, image
// source), raw prompt requirement, and connection/backend selection. Non-image
// action types are ignored.
func (m *Manager) ValidateAction(ctx context.Context, owner generation.Owner, typ string, payload map[string]any) error {
	// ValidateAction stays read-only; PrepareAction persists the admission
	// settings snapshot into the stored action/job payload.
	if ctx == nil {
		ctx = context.Background()
	}
	if m == nil {
		return apperr.Internal(errors.New("images: manager is nil"))
	}
	switch owner.Kind {
	case generation.OwnerChat:
		switch typ {
		case "image":
			p, err := generation.DecodeImagePayload(payload)
			if err != nil {
				return err
			}
			if p.ReplyRowID == "" { // one nobody asked for ends with a note instead
				if err := m.deps.Store.Room(ctx); err != nil {
					return err
				}
			}
			return m.validateChatImageAction(ctx, owner.ID, p)
		case "image.regenerate":
			rp, ov, err := generation.DecodeImageRegeneratePayload(payload)
			if err != nil {
				return err
			}
			if err := m.deps.Store.Room(ctx); err != nil {
				return err
			}
			return m.validateChatRegenerateAction(ctx, owner.ID, rp.ImageID, ov)
		default:
			return nil
		}
	case generation.OwnerCharacter, generation.OwnerUniverse:
		if typ != "image.generate" {
			return nil
		}
		p, err := generation.DecodeImagePayload(payload)
		if err != nil {
			return err
		}
		if err := m.deps.Store.Room(ctx); err != nil {
			return err
		}
		return m.validateEntityImageAction(ctx, string(owner.Kind), owner.ID, p)
	default:
		return nil
	}
}

func (m *Manager) validateChatImageAction(ctx context.Context, chatID string, p generation.ImagePayload) error {
	settings, err := m.effectiveSettings(ctx, chatID)
	if err != nil {
		return err
	}
	if _, err := m.resolveImageConnection(ctx, effectiveConnectionID(p.ConnectionID, settings.ConnectionID)); err != nil {
		return err
	}
	if err := requireChat(m); err != nil {
		return err
	}
	anchor := strings.TrimSpace(p.AnchorTurnID)
	variant := strings.TrimSpace(p.VariantOf)
	if anchor == "" && variant == "" {
		return nil
	}
	return m.deps.Chat.ReadTx(ctx, chatID, func(tx storage.Tx) error {
		if anchor != "" {
			if _, err := m.validateAnchorRowTx(ctx, tx, anchor); err != nil {
				return err
			}
		}
		if variant != "" {
			if _, err := variantRootTx(ctx, tx, variant); err != nil {
				return err
			}
		}
		return nil
	})
}

func (m *Manager) validateChatRegenerateAction(ctx context.Context, chatID, imageID string, ov generation.ImageOverrides) error {
	settings, err := m.effectiveSettings(ctx, chatID)
	if err != nil {
		return err
	}
	overrideConn := ""
	if ov.ConnectionID != nil {
		overrideConn = *ov.ConnectionID
	}
	if _, err := m.resolveImageConnection(ctx, effectiveConnectionID(overrideConn, settings.ConnectionID)); err != nil {
		return err
	}
	if err := requireChat(m); err != nil {
		return err
	}
	return m.deps.Chat.ReadTx(ctx, chatID, func(tx storage.Tx) error {
		source, err := getImageTx(ctx, tx, imageID)
		if err != nil {
			return err
		}
		mode, err := effectiveModeForRegenerate(source, ov)
		if err != nil {
			return err
		}
		prompt := source.Prompt
		if ov.Prompt != nil {
			prompt = *ov.Prompt
		}
		if mode == "raw" && strings.TrimSpace(prompt) == "" {
			return apperr.Validation("invalid action payload", "raw mode requires a prompt")
		}
		if _, err := m.resolveRegenerateAnchorTx(ctx, tx, source, ov); err != nil {
			return err
		}
		return nil
	})
}

func (m *Manager) validateEntityImageAction(ctx context.Context, entityKind, ownerID string, p generation.ImagePayload) error {
	settings, err := m.effectiveSettings(ctx, "")
	if err != nil {
		return err
	}
	if _, err := m.resolveImageConnection(ctx, effectiveConnectionID(p.ConnectionID, settings.ConnectionID)); err != nil {
		return err
	}
	if strings.TrimSpace(ownerID) == "" {
		return apperr.Validation("invalid owner", "owner id is required")
	}
	if m.deps.EntityInfo != nil {
		if _, err := m.deps.EntityInfo(ctx, entityKind, ownerID); err != nil {
			return err
		}
	}
	return nil
}

// PrepareAction implements generation.Options.PrepareAction for image actions.
// It resolves the effective image settings once and persists an admission
// snapshot into the stored action/job payload so execution never re-reads
// later profile or chat edits. Non-image actions return nil (unchanged).
func (m *Manager) PrepareAction(ctx context.Context, owner generation.Owner, typ string, payload map[string]any) (map[string]any, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if m == nil {
		return nil, apperr.Internal(errors.New("images: manager is nil"))
	}
	switch owner.Kind {
	case generation.OwnerChat:
		switch typ {
		case "image":
			p, err := generation.DecodeImagePayload(payload)
			if err != nil {
				return nil, err
			}
			snap, err := m.chatAdmissionSnapshot(ctx, owner.ID, p.ConnectionID)
			if err != nil {
				return nil, err
			}
			if p.Background {
				pieces, err := m.deps.Settings.PromptPieces(ctx)
				if err != nil {
					return nil, err
				}
				if snap.Focus = pieces.Background; len(p.Tags) > 0 {
					snap.Focus = strings.TrimSpace(snap.Focus + "\nThe place: " + strings.Join(p.Tags, ", "))
				}
				if snap.Height > snap.Width { // a view, not a portrait
					snap.Width, snap.Height = snap.Height, snap.Width
				}
			}
			out := clonePayloadMap(payload)
			out["snapshot"] = snapshotPayloadMap(snap)
			return out, nil
		case "image.regenerate":
			_, ov, err := generation.DecodeImageRegeneratePayload(payload)
			if err != nil {
				return nil, err
			}
			overrideConn := ""
			if ov.ConnectionID != nil {
				overrideConn = *ov.ConnectionID
			}
			snap, err := m.chatAdmissionSnapshot(ctx, owner.ID, overrideConn)
			if err != nil {
				return nil, err
			}
			out := clonePayloadMap(payload)
			out["snapshot"] = snapshotPayloadMap(snap)
			return out, nil
		default:
			return nil, nil
		}
	case generation.OwnerCharacter, generation.OwnerUniverse:
		if typ != "image.generate" {
			return nil, nil
		}
		p, err := generation.DecodeImagePayload(payload)
		if err != nil {
			return nil, err
		}
		var info EntityDetails
		if m.deps.EntityInfo != nil {
			if info, err = m.deps.EntityInfo(ctx, string(owner.Kind), owner.ID); err != nil {
				return nil, err
			}
		}
		snap, err := m.entityAdmissionSnapshot(ctx, info, p.ConnectionID)
		if err != nil {
			return nil, err
		}
		out := clonePayloadMap(payload)
		out["snapshot"] = snapshotPayloadMap(snap)
		return out, nil
	default:
		return nil, nil
	}
}

func (m *Manager) chatAdmissionSnapshot(ctx context.Context, chatID, actionConn string) (generation.ImageAdmissionSnapshot, error) {
	settings, err := m.effectiveSettings(ctx, chatID)
	if err != nil {
		return generation.ImageAdmissionSnapshot{}, err
	}
	connID := effectiveConnectionID(actionConn, settings.ConnectionID)
	snap, err := m.resolveImageConnection(ctx, connID)
	if err != nil {
		return generation.ImageAdmissionSnapshot{}, err
	}
	if m.deps.Settings == nil {
		return generation.ImageAdmissionSnapshot{}, apperr.NotConfigured("image settings provider is not configured")
	}
	layers, err := m.deps.Settings.StyleLayers(ctx, chatID)
	if err != nil {
		return generation.ImageAdmissionSnapshot{}, err
	}
	pieces, err := m.deps.Settings.PromptPieces(ctx)
	if err != nil {
		return generation.ImageAdmissionSnapshot{}, err
	}
	textgenConn, err := m.deps.Settings.ImageTextConnectionID(ctx, chatID)
	if err != nil {
		return generation.ImageAdmissionSnapshot{}, err
	}
	settings = connectionImageSettings(snap, settings)
	return generation.ImageAdmissionSnapshot{
		ConnectionID:        connID,
		MaxTokens:           settings.MaxTokens,
		MaxTurns:            settings.MaxTurns,
		Width:               settings.Width,
		Height:              settings.Height,
		Steps:               settings.Steps,
		Cfg:                 settings.Cfg,
		Style:               resolveLayeredImageStyle(layers.Profile, layers.Scenario, connectionImageStyle(snap), layers.ChatOverride),
		TextgenConnectionID: strings.TrimSpace(textgenConn),
		PromptPre:           pieces.TextgenPre,
		PromptPost:          pieces.TextgenPost,
	}, nil
}

func (m *Manager) entityAdmissionSnapshot(ctx context.Context, info EntityDetails, actionConn string) (generation.ImageAdmissionSnapshot, error) {
	settings, err := m.effectiveSettings(ctx, "")
	if err != nil {
		return generation.ImageAdmissionSnapshot{}, err
	}
	connID := effectiveConnectionID(actionConn, settings.ConnectionID)
	snap, err := m.resolveImageConnection(ctx, connID)
	if err != nil {
		return generation.ImageAdmissionSnapshot{}, err
	}
	if m.deps.Settings == nil {
		return generation.ImageAdmissionSnapshot{}, apperr.NotConfigured("image settings provider is not configured")
	}
	layers, err := m.deps.Settings.StyleLayers(ctx, "")
	if err != nil {
		return generation.ImageAdmissionSnapshot{}, err
	}
	pieces, err := m.deps.Settings.PromptPieces(ctx)
	if err != nil {
		return generation.ImageAdmissionSnapshot{}, err
	}
	settings = connectionImageSettings(snap, settings)
	return generation.ImageAdmissionSnapshot{
		ConnectionID: connID,
		MaxTokens:    settings.MaxTokens,
		MaxTurns:     settings.MaxTurns,
		Width:        settings.Width,
		Height:       settings.Height,
		Steps:        settings.Steps,
		Cfg:          settings.Cfg,
		Style:        resolveLayeredImageStyle(layers.Profile, info.Style, connectionImageStyle(snap), ""),
		PromptPre:    pieces.TextgenPre,
		PromptPost:   pieces.TextgenPost,
	}, nil
}

// connectionImageSettings puts the size, steps and CFG a connection sets before
// those of the chat or profile: they belong to its model. The general steps and
// CFG are for picture programs: a cloud model picks its own or refuses them, and
// a ComfyUI workflow brings its own, so neither gets the general ones (0).
func connectionImageSettings(snap provider.ConnectionSnapshot, settings ImageSettings) ImageSettings {
	backend, err := provider.ImageBackendFor(snap)
	if snap.Options["workflow"] != nil || err == nil && backend != provider.ImageBackendLocal {
		settings.Steps, settings.Cfg = 0, 0
	}
	width, _ := vals.IntValue(snap.Options["width"])
	height, _ := vals.IntValue(snap.Options["height"])
	if width > 0 && height > 0 {
		settings.Width, settings.Height = width, height
	}
	if steps, _ := vals.IntValue(snap.Options["steps"]); steps > 0 {
		settings.Steps = steps
	}
	switch cfg := snap.Options["cfg"].(type) {
	case float64:
		settings.Cfg = firstPositiveFloat(cfg, settings.Cfg)
	case int:
		settings.Cfg = firstPositiveFloat(float64(cfg), settings.Cfg)
	}
	return settings
}

// admissionSnapshot returns the persisted admission snapshot for one image job.
func admissionSnapshot(chatSnap, regenSnap *generation.ImageAdmissionSnapshot) (generation.ImageAdmissionSnapshot, error) {
	switch {
	case chatSnap != nil:
		return *chatSnap, nil
	case regenSnap != nil:
		return *regenSnap, nil
	default:
		return generation.ImageAdmissionSnapshot{}, apperr.NotConfigured("image job settings snapshot is missing")
	}
}
