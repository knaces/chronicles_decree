// Manager-adjacent CRUD lives here: the api/connection operations
// against storage. Types and validation are in types.go.
package api

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/storage"
)

// ErrNotFound is the storage error surfaced to callers.
var ErrNotFound = storage.ErrNotFound

// ErrInUse is the storage error surfaced to callers.
var ErrInUse = storage.ErrInUse

// Manager is the api/connection system's entry point over a storage
// manager. It owns no state; every call hits storage.
type Manager struct {
	store *storage.Manager
	// SecretChecker, when set, validates config.secret_name references
	// on create/update (strict policy: no dangling references).
	// Implemented by secrets.Manager and wired by main.
	SecretChecker SecretChecker
}

// SecretChecker reports whether a named secret exists.
type SecretChecker interface {
	Exists(ctx context.Context, name string) (bool, error)
}

// New wraps a storage manager.
func New(store *storage.Manager) *Manager { return &Manager{store: store} }

// checkSecret validates a secret reference when a checker is wired.
func (m *Manager) checkSecret(ctx context.Context, name string) error {
	name = strings.TrimSpace(name)
	if name == "" || m.SecretChecker == nil {
		return nil
	}
	exists, err := m.SecretChecker.Exists(ctx, name)
	if err != nil {
		return err
	}
	if !exists {
		return fmt.Errorf("%w: secret %q not found", apperr.ErrValidation, name)
	}
	return nil
}

// SecretReferenced reports whether any api config references a secret
// (satisfies secrets.ReferenceChecker).
func (m *Manager) SecretReferenced(ctx context.Context, name string) (bool, error) {
	apis, err := m.ListAPIs(ctx, "")
	if err != nil {
		return false, err
	}
	for _, a := range apis {
		if a.Config != nil && a.Config.SecretName == name {
			return true, nil
		}
	}
	return false, nil
}

// CreateAPI inserts a generic api configuration row.
func validateConcurrency(n int) error {
	if n < 0 {
		return fmt.Errorf("%w: max_concurrency must be >= 0", apperr.ErrValidation)
	}
	return nil
}

func (m *Manager) CreateAPI(ctx context.Context, a API) (API, error) {
	a.Type = strings.TrimSpace(a.Type)
	a.Name = strings.TrimSpace(a.Name)
	a.Protocol = strings.ToLower(strings.TrimSpace(a.Protocol))
	a.Connection = strings.TrimSpace(a.Connection)
	if !validType(a.Type) {
		return API{}, fmt.Errorf("%w: type %q must be 'chat' or 'image'", apperr.ErrValidation, a.Type)
	}
	if a.Protocol == "" {
		return API{}, fmt.Errorf("%w: protocol is required", apperr.ErrValidation)
	}
	spec, err := validateProvider(a.Protocol)
	if err != nil {
		return API{}, err
	}
	if !providerSupportsType(spec, a.Type) {
		return API{}, fmt.Errorf("%w: protocol %q does not support %q connections",
			apperr.ErrValidation, a.Protocol, a.Type)
	}
	if a.Name == "" {
		a.Name = spec.Label
	}
	if a.Config == nil {
		a.Config = &APIConfig{}
	}
	a.Config.Name = a.Name
	if err := validateEndpointConfig(spec, a.Config.Endpoint); err != nil {
		return API{}, err
	}
	if !validAuthScheme(a.Config.AuthScheme()) {
		return API{}, fmt.Errorf(
			"%w: config auth_scheme %q must be 'bearer', 'x-api-key', or 'none'",
			apperr.ErrValidation, a.Config.AuthScheme())
	}
	if err := m.checkSecret(ctx, a.Config.SecretName); err != nil {
		return API{}, err
	}
	if err := validateConcurrency(a.Config.MaxConcurrency); err != nil {
		return API{}, err
	}
	row, err := m.store.CreateAPI(ctx, storage.APIRecord{
		Type: a.Type, Connection: a.Connection, API: a.Protocol, Config: marshalConfig(a.Config),
	})
	if err != nil {
		return API{}, err
	}
	return apiFromRecord(row), nil
}

// GetAPI returns one api row by id.
func (m *Manager) GetAPI(ctx context.Context, id int64) (API, error) {
	row, err := m.store.GetAPI(ctx, id)
	if err != nil {
		return API{}, err
	}
	return apiFromRecord(row), nil
}

// ListAPIs returns api rows, optionally filtered by type (” = all).
func (m *Manager) ListAPIs(ctx context.Context, apiType string) ([]API, error) {
	rows, err := m.store.ListAPIs(ctx, apiType)
	if err != nil {
		return nil, err
	}
	apis := make([]API, 0, len(rows))
	for _, r := range rows {
		apis = append(apis, apiFromRecord(r))
	}
	return apis, nil
}

// UpdateAPI mutates an api row in place (non-empty fields overwrite).
func (m *Manager) UpdateAPI(ctx context.Context, id int64, a API) (API, error) {
	existing, err := m.GetAPI(ctx, id)
	if err != nil {
		return API{}, err
	}
	if a.Type != "" {
		if !validType(a.Type) {
			return API{}, fmt.Errorf("%w: type %q must be 'chat' or 'image'", apperr.ErrValidation, a.Type)
		}
		existing.Type = a.Type
	}
	if a.Name != "" {
		existing.Name = strings.TrimSpace(a.Name)
	}
	if a.Protocol != "" {
		existing.Protocol = strings.ToLower(strings.TrimSpace(a.Protocol))
	}
	if a.Connection != "" {
		existing.Connection = strings.TrimSpace(a.Connection)
	}
	if a.Config != nil {
		if !validAuthScheme(a.Config.AuthScheme()) {
			return API{}, fmt.Errorf(
				"%w: config auth_scheme %q must be 'bearer', 'x-api-key', or 'none'",
				apperr.ErrValidation, a.Config.AuthScheme())
		}
		if err := m.checkSecret(ctx, a.Config.SecretName); err != nil {
			return API{}, err
		}
		if err := validateConcurrency(a.Config.MaxConcurrency); err != nil {
			return API{}, err
		}
		existing.Config = a.Config
	}
	if existing.Config == nil {
		existing.Config = &APIConfig{}
	}
	if existing.Name == "" {
		existing.Name = existing.Protocol
	}
	existing.Config.Name = existing.Name
	spec, err := validateProvider(existing.Protocol)
	if err != nil {
		return API{}, err
	}
	if !providerSupportsType(spec, existing.Type) {
		return API{}, fmt.Errorf("%w: protocol %q does not support %q connections",
			apperr.ErrValidation, existing.Protocol, existing.Type)
	}
	if err := validateEndpointConfig(spec, existing.Config.Endpoint); err != nil {
		return API{}, err
	}
	conns, err := m.ListConnectionsForAPI(ctx, id)
	if err != nil {
		return API{}, err
	}
	for _, c := range conns {
		if !providerSupportsType(spec, c.Type) {
			return API{}, fmt.Errorf("%w: protocol %q does not support existing %q connection %d",
				apperr.ErrValidation, existing.Protocol, c.Type, c.ID)
		}
		if err := validateProviderConfig(existing.Protocol, c.Config); err != nil {
			return API{}, err
		}
	}
	row, err := m.store.UpdateAPI(ctx, id, storage.APIRecord{
		Type: existing.Type, Connection: existing.Connection, API: existing.Protocol,
		Config: marshalConfig(existing.Config),
	})
	if err != nil {
		return API{}, err
	}
	return apiFromRecord(row), nil
}

// DeleteAPI removes an api row. Fails with ErrInUse while connections
// still reference it.
func (m *Manager) DeleteAPI(ctx context.Context, id int64) error {
	return m.store.DeleteAPI(ctx, id)
}

// CreateConnection inserts a downstream connection row on top of api_id.
// type is optional: it inherits the parent api's type when omitted.
func (m *Manager) CreateConnection(ctx context.Context, c Connection) (Connection, error) {
	c.Type = strings.TrimSpace(c.Type)
	c.Name = strings.TrimSpace(c.Name)
	c.Provider = strings.TrimSpace(c.Provider)
	if c.Name == "" {
		return Connection{}, fmt.Errorf("%w: connection name is required", apperr.ErrValidation)
	}
	parent, err := m.GetAPI(ctx, c.APIID)
	if err != nil {
		return Connection{}, err
	}
	if c.Type == "" {
		c.Type = parent.Type
	}
	if !validType(c.Type) {
		return Connection{}, fmt.Errorf("%w: connection type %q must be 'chat' or 'image'", apperr.ErrValidation, c.Type)
	}
	if parent.Type != c.Type {
		return Connection{}, fmt.Errorf(
			"%w: connection type %q must match parent api %d type %q",
			apperr.ErrValidation, c.Type, c.APIID, parent.Type)
	}
	spec, err := validateProvider(parent.Protocol)
	if err != nil {
		return Connection{}, err
	}
	if !providerSupportsType(spec, c.Type) {
		return Connection{}, fmt.Errorf("%w: protocol %q does not support %q connections",
			apperr.ErrValidation, parent.Protocol, c.Type)
	}
	if c.Provider == "" {
		c.Provider = parent.Name
	}
	if err := validateProviderConfig(parent.Protocol, c.Config); err != nil {
		return Connection{}, err
	}
	if err := validateConfig(c.Type, c.Config); err != nil {
		return Connection{}, err
	}
	if c.Config != nil {
		if err := validateConcurrency(c.Config.MaxConcurrency); err != nil {
			return Connection{}, err
		}
	}
	row, err := m.store.CreateConnection(ctx, storage.ConnectionRecord{
		Type: c.Type, Name: c.Name, Provider: c.Provider, APIID: c.APIID,
		Config: marshalConfig(c.Config),
	})
	if err != nil {
		return Connection{}, err
	}
	return connectionFromRecord(row), nil
}

// GetConnection returns one connection row by id.
func (m *Manager) GetConnection(ctx context.Context, id int64) (Connection, error) {
	row, err := m.store.GetConnection(ctx, id)
	if err != nil {
		return Connection{}, err
	}
	return connectionFromRecord(row), nil
}

// ListConnections returns connection rows, optionally filtered by type.
func (m *Manager) ListConnections(ctx context.Context, connType string) ([]Connection, error) {
	rows, err := m.store.ListConnections(ctx, connType)
	if err != nil {
		return nil, err
	}
	conns := make([]Connection, 0, len(rows))
	for _, r := range rows {
		conns = append(conns, connectionFromRecord(r))
	}
	return conns, nil
}

// ListConnectionsForAPI returns the connections hanging off one api
// (UI: "connections under this api").
func (m *Manager) ListConnectionsForAPI(ctx context.Context, apiID int64) ([]Connection, error) {
	rows, err := m.store.ListConnectionsByAPI(ctx, apiID)
	if err != nil {
		return nil, err
	}
	conns := make([]Connection, 0, len(rows))
	for _, r := range rows {
		conns = append(conns, connectionFromRecord(r))
	}
	return conns, nil
}

// UpdateConnection mutates a connection row (non-empty fields
// overwrite, nil pointers leave alone).
func (m *Manager) UpdateConnection(ctx context.Context, id int64, c Connection) (Connection, error) {
	existing, err := m.GetConnection(ctx, id)
	if err != nil {
		return Connection{}, err
	}
	if c.Type != "" {
		if !validType(c.Type) {
			return Connection{}, fmt.Errorf("%w: connection type %q must be 'chat' or 'image'", apperr.ErrValidation, c.Type)
		}
		if c.Type != existing.Type {
			parent, err := m.GetAPI(ctx, existing.APIID)
			if err != nil {
				return Connection{}, err
			}
			if parent.Type != c.Type {
				return Connection{}, fmt.Errorf(
					"%w: connection type %q must match parent api type %q",
					apperr.ErrValidation, c.Type, parent.Type)
			}
		}
		existing.Type = c.Type
	}
	if c.Name != "" {
		existing.Name = strings.TrimSpace(c.Name)
	}
	if c.Provider != "" {
		existing.Provider = strings.TrimSpace(c.Provider)
	}
	if c.APIID != 0 {
		parent, err := m.GetAPI(ctx, c.APIID)
		if err != nil {
			return Connection{}, err
		}
		if parent.Type != existing.Type {
			return Connection{}, fmt.Errorf(
				"api: connection type %q must match new parent api type %q", existing.Type, parent.Type)
		}
		existing.APIID = c.APIID
	}
	if c.Config != nil {
		if err := validateConfig(existing.Type, c.Config); err != nil {
			return Connection{}, err
		}
		if err := validateConcurrency(c.Config.MaxConcurrency); err != nil {
			return Connection{}, err
		}
		existing.Config = c.Config
	}
	parent, err := m.GetAPI(ctx, existing.APIID)
	if err != nil {
		return Connection{}, err
	}
	spec, err := validateProvider(parent.Protocol)
	if err != nil {
		return Connection{}, err
	}
	if !providerSupportsType(spec, existing.Type) {
		return Connection{}, fmt.Errorf("%w: protocol %q does not support %q connections",
			apperr.ErrValidation, parent.Protocol, existing.Type)
	}
	if existing.Provider == "" {
		existing.Provider = parent.Name
	}
	if err := validateProviderConfig(parent.Protocol, existing.Config); err != nil {
		return Connection{}, err
	}
	row, err := m.store.UpdateConnection(ctx, id, storage.ConnectionRecord{
		Type: existing.Type, Name: existing.Name, Provider: existing.Provider, APIID: existing.APIID,
		Config: marshalConfig(existing.Config),
	})
	if err != nil {
		return Connection{}, err
	}
	return connectionFromRecord(row), nil
}

// DeleteConnection removes a connection row.
func (m *Manager) DeleteConnection(ctx context.Context, id int64) error {
	return m.store.DeleteConnection(ctx, id)
}

// ResolveAPI folds an api row into a dialable target without any
// downstream connection choices (no model/params/tokenizer). Model
// listing and other api-level probes use this.
func (m *Manager) ResolveAPI(ctx context.Context, apiID int64) (ResolvedConnection, error) {
	a, err := m.GetAPI(ctx, apiID)
	if err != nil {
		return ResolvedConnection{}, err
	}
	if _, err := validateProvider(a.Protocol); err != nil {
		return ResolvedConnection{}, err
	}
	ep := EndpointConfig{}
	if a.Config != nil {
		ep = a.Config.Endpoint
	}
	base, source, clientIP, err := resolveEndpoint(ctx, a.Protocol, a.Connection, ep)
	if err != nil {
		return ResolvedConnection{}, err
	}
	rc := ResolvedConnection{
		Type:           a.Type,
		APIID:          a.ID,
		API:            a.Protocol,
		Provider:       a.Name,
		Connection:     base,
		AuthScheme:     a.Config.AuthScheme(),
		Headers:        make(map[string]string),
		EndpointMode:   normalizedEndpoint(ep).Mode,
		EndpointSource: source,
		ClientIP:       clientIP,
	}
	if a.Config != nil {
		for k, v := range a.Config.Headers {
			rc.Headers[k] = v
		}
		rc.SecretName = a.Config.SecretName
	}
	return rc, nil
}

// ResolveConnection folds a connection into its effective,
// ready-to-dial values, inheriting the parent API endpoint and auth.
func (m *Manager) ResolveConnection(ctx context.Context, connID int64) (ResolvedConnection, error) {
	c, err := m.GetConnection(ctx, connID)
	if err != nil {
		return ResolvedConnection{}, err
	}
	a, err := m.GetAPI(ctx, c.APIID)
	if err != nil {
		return ResolvedConnection{}, fmt.Errorf("api: connection %d parent api: %w", connID, err)
	}
	spec, err := validateProvider(a.Protocol)
	if err != nil {
		return ResolvedConnection{}, err
	}
	if !providerSupportsType(spec, c.Type) {
		return ResolvedConnection{}, fmt.Errorf("%w: protocol %q does not support %q connections",
			apperr.ErrValidation, a.Protocol, c.Type)
	}
	ep := EndpointConfig{}
	if a.Config != nil {
		ep = a.Config.Endpoint
	}
	// Compatibility fallback for data written by the first local-provider
	// implementation, where endpoint policy lived on the connection.
	if strings.TrimSpace(ep.Mode) == "" && c.Config != nil && strings.TrimSpace(c.Config.Endpoint.Mode) != "" {
		ep = c.Config.Endpoint
	}
	base, source, clientIP, err := resolveEndpoint(ctx, a.Protocol, a.Connection, ep)
	if err != nil {
		return ResolvedConnection{}, err
	}
	providerName := a.Name
	if providerName == "" {
		providerName = c.Provider
	}
	rc := ResolvedConnection{
		ID:             c.ID,
		Type:           c.Type,
		Name:           c.Name,
		Provider:       providerName,
		APIID:          a.ID,
		API:            a.Protocol,
		Connection:     base,
		AuthScheme:     a.Config.AuthScheme(),
		Headers:        make(map[string]string),
		EndpointMode:   normalizedEndpoint(ep).Mode,
		EndpointSource: source,
		ClientIP:       clientIP,
	}
	if a.Config != nil {
		for k, v := range a.Config.Headers {
			rc.Headers[k] = v
		}
		rc.SecretName = a.Config.SecretName
	}
	if c.Config != nil {
		for k, v := range c.Config.ExtraHeader {
			rc.Headers[k] = v
		}
		rc.Params = c.Config.Params
		rc.Model = c.Config.Model
		rc.Tokenizer = c.Config.Tokenizer
		rc.ProviderConfig = c.Config.ProviderConfig
	}
	return rc, nil
}

// marshalConfig serializes a config blob for storage (nil -> NULL).
func marshalConfig(v any) json.RawMessage {
	if v == nil {
		return nil
	}
	b, err := json.Marshal(v)
	if err != nil {
		return nil
	}
	return b
}

func apiFromRecord(r storage.APIRecord) API {
	a := API{ID: r.ID, Type: r.Type, Connection: r.Connection, Protocol: r.API}
	if len(r.Config) > 0 {
		a.Config = new(APIConfig)
		_ = json.Unmarshal(r.Config, a.Config)
	}
	if a.Config != nil && strings.TrimSpace(a.Config.Name) != "" {
		a.Name = strings.TrimSpace(a.Config.Name)
	} else {
		a.Name = a.Protocol
	}
	return a
}

func connectionFromRecord(r storage.ConnectionRecord) Connection {
	c := Connection{ID: r.ID, Type: r.Type, Name: r.Name, Provider: r.Provider, APIID: r.APIID}
	if len(r.Config) > 0 {
		c.Config = new(ConnectionConfig)
		_ = json.Unmarshal(r.Config, c.Config)
	}
	return c
}
