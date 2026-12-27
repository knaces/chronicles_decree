package images

import (
	"context"
	"fmt"
	"io"
	"slices"
	"strings"

	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/provider"
)

// AvatarOwner is a gallery whose first picture is a character's avatar.
type AvatarOwner struct {
	Kind string
	ID   string
}

func (o AvatarOwner) key() string { return o.Kind + ":" + o.ID }

// AvatarReference is one avatar that goes along with a picture request.
type AvatarReference struct {
	EntityKind string `json:"entity_kind"`
	EntityID   string `json:"entity_id"`
	AssetID    string `json:"asset_id"`
	Name       string `json:"name"`
}

// referenceTypes are the picture formats every provider with references takes.
var referenceTypes = []string{"image/png", "image/jpeg", "image/webp"}

// references picks the avatars that go along with prompt: those of the
// characters it names, and of always, who is in the picture whatever it says.
// without lists owners the user took out ("kind:id"). It is empty while the
// connection does not send avatars.
func (m *Manager) references(ctx context.Context, connectionID, prompt string, always, looks []CharacterLook, without []string) ([]AvatarReference, error) {
	if m.deps.ReferenceLimit == nil || m.deps.Media == nil {
		return nil, nil
	}
	limit, err := m.deps.ReferenceLimit(ctx, connectionID)
	if err != nil || limit <= 0 {
		return nil, err
	}
	names := make([]string, len(looks))
	for i, look := range looks {
		names[i] = look.Name
	}
	shown := slices.Clone(always)
	for i, named := range lore.NamesIn(prompt, names) {
		if named {
			shown = append(shown, looks[i])
		}
	}
	if len(shown) == 0 {
		return nil, nil
	}
	avatars, err := m.deps.Media.Avatars(ctx)
	if err != nil {
		return nil, err
	}
	assets := map[string]string{}
	for _, avatar := range avatars {
		assets[AvatarOwner{avatar.EntityKind, avatar.EntityID}.key()] = avatar.AssetID
	}
	var out []AvatarReference
	for _, look := range shown {
		for _, owner := range look.Avatars {
			id := assets[owner.key()]
			if id == "" {
				continue
			}
			asset, err := m.deps.Media.Get(ctx, owner.Kind, owner.ID, id)
			if err != nil {
				return nil, err
			}
			if !slices.Contains(referenceTypes, asset.MIME) {
				continue
			}
			if !slices.Contains(without, owner.key()) {
				out = append(out, AvatarReference{EntityKind: owner.Kind, EntityID: owner.ID, AssetID: id, Name: look.Name})
			}
			break
		}
		if len(out) == limit {
			break
		}
	}
	return out, nil
}

// attach puts the avatars on a request and says in its prompt who each one is.
func (m *Manager) attach(ctx context.Context, req *provider.GenerateImageRequest, refs []AvatarReference) error {
	if len(refs) == 0 {
		return nil
	}
	var who []string
	for _, ref := range refs {
		data, mime, err := m.readAvatar(ctx, ref)
		if err != nil {
			if ctx.Err() != nil {
				return err
			}
			// The picture is worth more than one avatar that cannot be read.
			m.logger.Error("images: read avatar failed", "kind", ref.EntityKind, "entity_id", ref.EntityID, "error", err)
			continue
		}
		req.References = append(req.References, provider.ReferenceImage{MIME: mime, Data: data})
		who = append(who, fmt.Sprintf("picture %d is %s", len(who)+1, ref.Name))
	}
	if len(who) == 0 {
		return nil
	}
	req.Prompt += "\nThe attached pictures show how characters look: " + strings.Join(who, ", ") + "."
	return nil
}

func (m *Manager) readAvatar(ctx context.Context, ref AvatarReference) ([]byte, string, error) {
	file, asset, err := m.deps.Media.OpenAsset(ctx, ref.EntityKind, ref.EntityID, ref.AssetID)
	if err != nil {
		return nil, "", err
	}
	defer func() { _ = file.Close() }()
	data, err := io.ReadAll(file)
	return data, asset.MIME, err
}

// chatReferences are the avatars for a chat picture with this prompt. A raw
// prompt goes out as it is, without any.
func (m *Manager) chatReferences(ctx context.Context, chatID, connectionID, origin, prompt string, without []string) ([]AvatarReference, error) {
	if origin == OriginRaw || m.deps.PromptSource == nil {
		return nil, nil
	}
	snap, err := m.deps.PromptSource.Snapshot(ctx, chatID)
	if err != nil {
		return nil, err
	}
	return m.references(ctx, connectionID, prompt, nil, chatLooks(snap), without)
}

// entityReferences are the avatars for the picture of a card: its own, unless
// it is a universe, and those of the characters its prompt names.
func (m *Manager) entityReferences(ctx context.Context, kind, id, connectionID, prompt string, without []string) ([]AvatarReference, error) {
	if m.deps.EntityInfo == nil {
		return nil, nil
	}
	info, err := m.deps.EntityInfo(ctx, kind, id)
	if err != nil {
		return nil, err
	}
	var own []CharacterLook
	if !info.World {
		own = []CharacterLook{{Name: info.Name, Avatars: []AvatarOwner{{kind, id}}}}
	}
	return m.references(ctx, connectionID, prompt, own, info.Cast, without)
}

// AvatarQuery is a picture somebody is about to ask for, in a chat or for
// the card named by EntityKind and EntityID.
type AvatarQuery struct {
	ChatID     string   `json:"chat_id,omitempty"`
	EntityKind string   `json:"entity_kind,omitempty"`
	EntityID   string   `json:"entity_id,omitempty"`
	Prompt     string   `json:"prompt"`
	Without    []string `json:"without_avatars,omitempty"`
}

// ReferencesFor tells which avatars would go along with a picture.
func (m *Manager) ReferencesFor(ctx context.Context, q AvatarQuery) ([]AvatarReference, error) {
	settings, err := m.effectiveSettings(ctx, q.ChatID)
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(settings.ConnectionID) == "" {
		return nil, nil
	}
	if q.ChatID != "" {
		return m.chatReferences(ctx, q.ChatID, settings.ConnectionID, OriginScene, q.Prompt, q.Without)
	}
	return m.entityReferences(ctx, q.EntityKind, q.EntityID, settings.ConnectionID, q.Prompt, q.Without)
}
