package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/uistate"
)

// uiStateManager is the slice of uistate.Manager the edge calls. It lets the
// route module stay decoupled from how Space carries the manager value.
type uiStateManager interface {
	Read(ctx context.Context, ui string, req uistate.ReadRequest) (uistate.ReadResult, error)
	Get(ctx context.Context, ui, namespace, key, scope string) (uistate.Row, error)
	Put(ctx context.Context, ui, namespace, key string, req uistate.PutRequest) (uistate.Row, error)
	Delete(ctx context.Context, ui, namespace, key, scope string) error
	DeleteNamespace(ctx context.Context, ui, namespace, scope string) (int64, error)
	Feed(ctx context.Context, after int64, emit func(uistate.Event) error) error
}

func uiStateOf(c *Call) (uiStateManager, error) {
	if c.Space == nil || c.Space.UIState == nil {
		return nil, apperr.Internal(errors.New("httpapi: ui-state manager is not available"))
	}
	m, ok := any(c.Space.UIState).(uiStateManager)
	if !ok {
		return nil, apperr.Internal(errors.New("httpapi: ui-state manager has unexpected type"))
	}
	return m, nil
}

func uiStateScope(c *Call) string {
	scope := c.Request.URL.Query().Get("scope")
	if scope == "" {
		return uistate.DefaultScope
	}
	return scope
}

// RegisterUIStateRoutes registers the generic UI-state datastore and change
// feed routes into reg.
func RegisterUIStateRoutes(reg *Registry, deps Deps) {
	h := &handlers{deps: deps}

	Register[UIStateReadRequest, UIStateReadResponse](reg, http.MethodPost, "/ui-state/read",
		"Batch-read UI-state rows selected by scopes and namespaces", AccessSession, h.uiStateRead)

	Register[NoRequest, UIStateRow](reg, http.MethodGet, "/ui-state/{ui}/{namespace}/{key}",
		"Get one UI-state row", AccessSession, h.uiStateGet)

	Register[UIStatePutRequest, UIStateRow](reg, http.MethodPut, "/ui-state/{ui}/{namespace}/{key}",
		"Create or update one UI-state row with revision compare or overwrite", AccessSession, h.uiStatePut)

	Register[Empty, Empty](reg, http.MethodDelete, "/ui-state/{ui}/{namespace}/{key}",
		"Delete one UI-state row", AccessSession, h.uiStateDelete)

	Register[Empty, UIStateDeleteNamespaceResponse](reg, http.MethodDelete, "/ui-state/{ui}/{namespace}",
		"Delete every key in one UI-state namespace scope", AccessSession, h.uiStateDeleteNamespace)

	RegisterStream[NoRequest, UIStateEventResponse](reg, http.MethodGet, "/ui-state/events",
		"UI-state change feed (SSE stream of events after a cursor)", AccessSession, h.uiStateEvents)
}

func (h *handlers) uiStateRead(c *Call, req UIStateReadRequest) (UIStateReadResponse, error) {
	m, err := uiStateOf(c)
	if err != nil {
		return UIStateReadResponse{}, err
	}
	result, err := m.Read(c.Context, req.UI, uistate.ReadRequest{
		Scopes: req.Scopes,
		Select: req.Select,
	})
	if err != nil {
		return UIStateReadResponse{}, err
	}
	rows := make([]UIStateRow, 0, len(result.Rows))
	for _, row := range result.Rows {
		rows = append(rows, uiStateRowDTO(row))
	}
	return UIStateReadResponse{
		UI:     result.UI,
		Limits: uiStateLimitsDTO(result.Limits),
		Rows:   rows,
	}, nil
}

func (h *handlers) uiStateGet(c *Call, _ NoRequest) (UIStateRow, error) {
	m, err := uiStateOf(c)
	if err != nil {
		return UIStateRow{}, err
	}
	row, err := m.Get(c.Context, c.Params["ui"], c.Params["namespace"], c.Params["key"], uiStateScope(c))
	if err != nil {
		return UIStateRow{}, err
	}
	return uiStateRowDTO(row), nil
}

func (h *handlers) uiStatePut(c *Call, req UIStatePutRequest) (UIStateRow, error) {
	m, err := uiStateOf(c)
	if err != nil {
		return UIStateRow{}, err
	}
	putReq := uistate.PutRequest{
		Scope:         uiStateScope(c),
		Revision:      req.Revision,
		SchemaVersion: req.SchemaVersion,
		Overwrite:     req.Overwrite,
	}
	if req.Value != nil {
		v := append(json.RawMessage(nil), req.Value...)
		putReq.Value = &v
	}
	if req.Patch != nil {
		p := append(json.RawMessage(nil), req.Patch...)
		putReq.Patch = &p
	}
	row, err := m.Put(c.Context, c.Params["ui"], c.Params["namespace"], c.Params["key"], putReq)
	if err != nil {
		return UIStateRow{}, err
	}
	return uiStateRowDTO(row), nil
}

func (h *handlers) uiStateDelete(c *Call, _ Empty) (Empty, error) {
	m, err := uiStateOf(c)
	if err != nil {
		return Empty{}, err
	}
	if err := m.Delete(c.Context, c.Params["ui"], c.Params["namespace"], c.Params["key"], uiStateScope(c)); err != nil {
		return Empty{}, err
	}
	return Empty{}, nil
}

func (h *handlers) uiStateDeleteNamespace(c *Call, _ Empty) (UIStateDeleteNamespaceResponse, error) {
	m, err := uiStateOf(c)
	if err != nil {
		return UIStateDeleteNamespaceResponse{}, err
	}
	deleted, err := m.DeleteNamespace(c.Context, c.Params["ui"], c.Params["namespace"], uiStateScope(c))
	if err != nil {
		return UIStateDeleteNamespaceResponse{}, err
	}
	return UIStateDeleteNamespaceResponse{Deleted: deleted}, nil
}

func (h *handlers) uiStateEvents(c *Call, _ NoRequest) error {
	m, err := uiStateOf(c)
	if err != nil {
		return err
	}
	after, err := parseUIStateAfter(c.Request.URL.Query().Get("after"))
	if err != nil {
		return err
	}

	w := newSSEWriter(c)
	w.Start()
	defer w.Close()

	return m.Feed(c.Context, after, func(ev uistate.Event) error {
		data, err := json.Marshal(uiStateEventDTO(ev))
		if err != nil {
			return err
		}
		return w.WriteData(ev.Seq, "", data)
	})
}

func parseUIStateAfter(raw string) (int64, error) {
	if raw == "" {
		return 0, nil
	}
	after, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || after < 0 {
		return 0, apperr.Validation("invalid ui-state feed cursor", "after must be a non-negative integer")
	}
	return after, nil
}
