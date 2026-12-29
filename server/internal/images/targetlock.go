package images

import (
	"context"
	"strings"

	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/storage"
)

// ResolveTargetLock canonicalizes the admission target lock for one image
// action inside the caller's owner write transaction (chat DB tx for chat
// owners, profile DB tx otherwise). It mirrors execution anchor and variant
// group resolution so equivalent image targets conflict and distinct anchors
// do not. Non-image types and owners return handled=false.
func (m *Manager) ResolveTargetLock(ctx context.Context, tx storage.Tx, owner generation.Owner, typ string, payload map[string]any) (generation.TargetLock, bool, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	switch owner.Kind {
	case generation.OwnerChat:
		switch typ {
		case "image":
			p, err := generation.DecodeImagePayload(payload)
			if err != nil {
				return generation.TargetLock{}, false, err
			}
			// An automatic picture has its id already and locks like its later
			// variants, so while it is made its turn is free for others.
			member := p.ID
			if variantOf := strings.TrimSpace(p.VariantOf); variantOf != "" {
				root, err := variantRootTx(ctx, tx, variantOf)
				if err != nil {
					return generation.TargetLock{}, false, err
				}
				member = root
			}
			anchor, err := m.resolveAnchorTx(ctx, tx, p.AnchorTurnID, nil, false)
			if err != nil {
				return generation.TargetLock{}, false, err
			}
			turn := ""
			if anchor != nil {
				turn = *anchor
			}
			return generation.TargetLock{
				ChatID: owner.ID,
				Member: member,
				Turn:   turn,
				Type:   "image",
			}, true, nil
		case "image.regenerate":
			rp, ov, err := generation.DecodeImageRegeneratePayload(payload)
			if err != nil {
				return generation.TargetLock{}, false, err
			}
			source, err := getImageTx(ctx, tx, rp.ImageID)
			if err != nil {
				return generation.TargetLock{}, false, err
			}
			anchor, err := m.resolveRegenerateAnchorTx(ctx, tx, source, ov)
			if err != nil {
				return generation.TargetLock{}, false, err
			}
			turn := ""
			if anchor != nil {
				turn = *anchor
			}
			return generation.TargetLock{
				ChatID: owner.ID,
				Member: imageGroupRoot(source),
				Turn:   turn,
				Type:   "image",
			}, true, nil
		default:
			return generation.TargetLock{}, false, nil
		}
	case generation.OwnerCharacter, generation.OwnerUniverse:
		if typ != "image.generate" {
			return generation.TargetLock{}, false, nil
		}
		if _, err := generation.DecodeImagePayload(payload); err != nil {
			return generation.TargetLock{}, false, err
		}
		return generation.TargetLock{
			ChatID: string(owner.Kind) + ":" + owner.ID,
			Type:   "entity_image",
		}, true, nil
	default:
		return generation.TargetLock{}, false, nil
	}
}
