package httpapi

import (
	"encoding/json"

	"chronicles-decree/server/internal/extensions"
)

// ExtensionRecordView is one chat-scoped extension store record. Value is the
// stored canonical JSON value; missing-definition records stay readable raw.
type ExtensionRecordView struct {
	ExtUID    string          `json:"ext_uid"`
	Namespace string          `json:"namespace"`
	Entry     string          `json:"entry"`
	Value     json.RawMessage `json:"value"`
	Revision  int64           `json:"revision"`
	CreatedAt int64           `json:"created_at"`
	UpdatedAt int64           `json:"updated_at"`
}

// ChatExtensionsResponse is GET /chats/{id}/extensions: active card
// definitions (raw envelopes in card order; disabled included, malformed
// skipped), all stored records ordered by (ext_uid, namespace, entry), and the
// displays with their own layout.
type ChatExtensionsResponse struct {
	Definitions []json.RawMessage     `json:"definitions"`
	Records     []ExtensionRecordView `json:"records"`
	Layouts     []ExtensionLayoutView `json:"layouts"`
	// Pictures are what the names in image fields stand for; a name without a
	// picture is not listed.
	Pictures []ExtensionPictureView `json:"pictures"`
	// Owners names the character of each definition that a character brought;
	// the others are the universe card's.
	Owners []ExtensionOwnerView `json:"owners"`
}

// ExtensionOwnerView is the character whose card has a definition.
type ExtensionOwnerView struct {
	ExtUID      string `json:"ext_uid"`
	CharacterID string `json:"character_id"`
	Name        string `json:"name"`
}

// ExtensionPreviewRequest is POST /extensions/preview: one definition as an
// editor holds it. The response lists its init values as records. Nothing is
// stored.
type ExtensionPreviewRequest struct {
	Definition json.RawMessage `json:"definition"`
	// UniverseID is the card being edited; its galleries fill image fields.
	UniverseID string `json:"universe_id,omitempty"`
	// CharacterID is the same for a character.
	CharacterID string `json:"character_id,omitempty"`
}

// ExtensionPictureView is the gallery picture that one name in an entry's image
// fields stands for.
type ExtensionPictureView struct {
	ExtUID     string `json:"ext_uid"`
	Namespace  string `json:"namespace"`
	Entry      string `json:"entry"`
	Name       string `json:"name"`
	EntityKind string `json:"entity_kind"`
	EntityID   string `json:"entity_id"`
	MediaID    string `json:"media_id"`
}

// ExtensionLayoutView is the own layout of one display, filled in for each of
// its entries. Nodes are a tree of tags and text (extensions.LayoutNode). With
// error set the display shows as a plain list.
type ExtensionLayoutView struct {
	ExtUID  string                     `json:"ext_uid"`
	Display string                     `json:"display"`
	Error   string                     `json:"error,omitempty"`
	Entries []ExtensionLayoutEntryView `json:"entries"`
}

// ExtensionLayoutEntryView is a filled-in layout of one entry.
type ExtensionLayoutEntryView struct {
	Entry string          `json:"entry"`
	Nodes json.RawMessage `json:"nodes"`
}

func extensionLayoutViews(layouts []extensions.Layout) ([]ExtensionLayoutView, error) {
	out := make([]ExtensionLayoutView, 0, len(layouts))
	for _, layout := range layouts {
		view := ExtensionLayoutView{ExtUID: layout.ExtUID, Display: layout.Display, Error: layout.Error, Entries: []ExtensionLayoutEntryView{}}
		for _, entry := range layout.Entries {
			nodes, err := json.Marshal(entry.Nodes)
			if err != nil {
				return nil, err
			}
			view.Entries = append(view.Entries, ExtensionLayoutEntryView{Entry: entry.Entry, Nodes: nodes})
		}
		out = append(out, view)
	}
	return out, nil
}

func extensionRecordViewDTO(rec extensions.Record) ExtensionRecordView {
	value := json.RawMessage(rec.ValueJSON)
	if len(value) > 0 {
		value = append(json.RawMessage(nil), value...)
	}
	return ExtensionRecordView{
		ExtUID:    rec.ExtUID,
		Namespace: rec.Namespace,
		Entry:     rec.Entry,
		Value:     value,
		Revision:  rec.Revision,
		CreatedAt: rec.CreatedAt,
		UpdatedAt: rec.UpdatedAt,
	}
}
