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
// skipped) plus all stored records ordered by (ext_uid, namespace, entry).
type ChatExtensionsResponse struct {
	Definitions []json.RawMessage     `json:"definitions"`
	Records     []ExtensionRecordView `json:"records"`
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
