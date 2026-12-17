package httpapi

import (
	"encoding/json"

	"chronicles-decree/server/internal/uistate"
)

// UIStateLimits is the advertised cap set returned by reads.
type UIStateLimits struct {
	RowsPerUI       int64 `json:"rows_per_ui"`
	BytesPerUI      int64 `json:"bytes_per_ui"`
	BytesPerProfile int64 `json:"bytes_per_profile"`
	RowBytes        int64 `json:"row_bytes"`
}

// UIStateRow is one UI-state row DTO.
type UIStateRow struct {
	Namespace     string          `json:"namespace"`
	Key           string          `json:"key"`
	Scope         string          `json:"scope"`
	Revision      int64           `json:"revision"`
	SchemaVersion int64           `json:"schema_version"`
	UpdatedAt     int64           `json:"updated_at"`
	Bytes         int64           `json:"bytes"`
	Value         json.RawMessage `json:"value"`
}

// UIStateReadRequest is POST /ui-state/read.
type UIStateReadRequest struct {
	UI     string              `json:"ui"`
	Scopes []string            `json:"scopes,omitempty"`
	Select map[string][]string `json:"select"`
}

// UIStateReadResponse is the POST /ui-state/read response.
type UIStateReadResponse struct {
	UI     string        `json:"ui"`
	Limits UIStateLimits `json:"limits"`
	Rows   []UIStateRow  `json:"rows"`
}

// UIStatePutRequest is PUT /ui-state/{ui}/{namespace}/{key}. Value and Patch
// are raw JSON so a present JSON null is distinguishable from an absent field.
type UIStatePutRequest struct {
	Revision      int64           `json:"revision"`
	SchemaVersion int64           `json:"schema_version,omitempty"`
	Value         json.RawMessage `json:"value,omitempty"`
	Patch         json.RawMessage `json:"patch,omitempty"`
	Overwrite     bool            `json:"overwrite,omitempty"`
}

// UIStateDeleteNamespaceResponse is DELETE /ui-state/{ui}/{namespace}.
type UIStateDeleteNamespaceResponse struct {
	Deleted int64 `json:"deleted"`
}

// UIStateEventResponse is one change-feed event (SSE data payload).
type UIStateEventResponse struct {
	Seq       int64  `json:"seq"`
	Op        string `json:"op"`
	UI        string `json:"ui"`
	Namespace string `json:"namespace"`
	Key       string `json:"key"`
	Scope     string `json:"scope"`
	Revision  int64  `json:"revision"`
	CreatedAt int64  `json:"created_at"`
}

func uiStateLimitsDTO(l uistate.Limits) UIStateLimits {
	return UIStateLimits{
		RowsPerUI:       l.RowsPerUI,
		BytesPerUI:      l.BytesPerUI,
		BytesPerProfile: l.BytesPerProfile,
		RowBytes:        l.RowBytes,
	}
}

func uiStateRowDTO(r uistate.Row) UIStateRow {
	return UIStateRow{
		Namespace:     r.Namespace,
		Key:           r.Key,
		Scope:         r.Scope,
		Revision:      r.Revision,
		SchemaVersion: r.SchemaVersion,
		UpdatedAt:     r.UpdatedAt,
		Bytes:         r.Bytes,
		Value:         r.Value,
	}
}

func uiStateEventDTO(ev uistate.Event) UIStateEventResponse {
	return UIStateEventResponse{
		Seq:       ev.Seq,
		Op:        ev.Op,
		UI:        ev.UI,
		Namespace: ev.Namespace,
		Key:       ev.Key,
		Scope:     ev.Scope,
		Revision:  ev.Revision,
		CreatedAt: ev.CreatedAt,
	}
}
