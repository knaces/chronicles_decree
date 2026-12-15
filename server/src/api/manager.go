// Manager-adjacent CRUD lives here: the api/connection operations
// against storage. Types and validation are in types.go.
package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"strings"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/defaults"
	"chronicles-decree/server/src/notify"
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
	// imageDefaults resolves the profile image layer a new or backfilled
	// image/multimodal connection snapshots. Nil stores only caller values.
	imageDefaults func(context.Context) ImageDefaults
	// notifier publishes connection changes after commit so open Scroll
	// engines rebuild their connection-owned budget/cache.
	notifier notify.Publisher
}

// SetNotifier installs the space change bus (nil disables publishing).
func (m *Manager) SetNotifier(fn notify.PublishFunc) { m.notifier.SetNotifier(fn) }

func (m *Manager) notifyConnections() {
	m.notifier.Emit(notify.Change{Kind: notify.KindConnections})
}

// SecretChecker reports whether a named secret exists.
type SecretChecker interface {
	Exists(ctx context.Context, name string) (bool, error)
}

// ImageDefaults is the profile image layer a connection snapshots: the
// materialized profile value before any connection or scenario customization.
type ImageDefaults struct {
	TextgenPre        string
	TextgenPost       string
	FocusInstructions map[string]string
	Prompt            string
	Negative          string
	Width             int
	Height            int
	Steps             int
	CFG               float64
}

// New wraps a storage manager.
func New(store *storage.Manager) *Manager { return &Manager{store: store} }

// SetImageDefaults wires the profile image layer used to seed empty fields on
// image and multimodal connections. The callback is read per create/sweep, so
// it always reflects the current profile value.
func (m *Manager) SetImageDefaults(fn func(context.Context) ImageDefaults) {
	m.imageDefaults = fn
}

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
	apis, err := m.ListAPIs(ctx)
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

// seedImageDefaults fills only empty image fields and missing focus keys. An
// existing value is a user override and must survive a one-time backfill.
func seedImageDefaults(cfg *ConnectionConfig, d ImageDefaults) bool {
	if cfg == nil {
		return false
	}
	changed := false
	if strings.TrimSpace(cfg.ImageTextgenPre) == "" && strings.TrimSpace(d.TextgenPre) != "" {
		cfg.ImageTextgenPre = d.TextgenPre
		changed = true
	}
	if strings.TrimSpace(cfg.ImageTextgenPost) == "" && strings.TrimSpace(d.TextgenPost) != "" {
		cfg.ImageTextgenPost = d.TextgenPost
		changed = true
	}
	if strings.TrimSpace(cfg.ImagePrompt) == "" && strings.TrimSpace(d.Prompt) != "" {
		cfg.ImagePrompt = d.Prompt
		changed = true
	}
	if strings.TrimSpace(cfg.ImageNegative) == "" && strings.TrimSpace(d.Negative) != "" {
		cfg.ImageNegative = d.Negative
		changed = true
	}
	if len(d.FocusInstructions) > 0 {
		for focus, instruction := range d.FocusInstructions {
			if _, ok := cfg.ImageFocusInstructions[focus]; ok {
				continue
			}
			if cfg.ImageFocusInstructions == nil {
				cfg.ImageFocusInstructions = make(map[string]string, len(d.FocusInstructions))
			}
			cfg.ImageFocusInstructions[focus] = instruction
			changed = true
		}
	}
	if cfg.ImageWidth == 0 && d.Width != 0 {
		cfg.ImageWidth = d.Width
		changed = true
	}
	if cfg.ImageHeight == 0 && d.Height != 0 {
		cfg.ImageHeight = d.Height
		changed = true
	}
	if cfg.ImageSteps == 0 && d.Steps != 0 {
		cfg.ImageSteps = d.Steps
		changed = true
	}
	if cfg.ImageCFG == 0 && d.CFG != 0 {
		cfg.ImageCFG = d.CFG
		changed = true
	}
	return changed
}

// CreateAPI inserts a generic api configuration row.
func validateConcurrency(n int) error {
	if n < 0 {
		return fmt.Errorf("%w: max_concurrency must be >= 0", apperr.ErrValidation)
	}
	return nil
}

func (m *Manager) CreateAPI(ctx context.Context, a API) (API, error) {
	a.Name = strings.TrimSpace(a.Name)
	a.Protocol = strings.ToLower(strings.TrimSpace(a.Protocol))
	a.Connection = strings.TrimSpace(a.Connection)
	if a.Protocol == "" {
		return API{}, fmt.Errorf("%w: protocol is required", apperr.ErrValidation)
	}
	spec, err := validateProvider(a.Protocol)
	if err != nil {
		return API{}, err
	}
	a.Connection = providerBaseURL(spec, a.Connection)
	if a.Name == "" {
		a.Name = spec.Label
	}
	if a.Config == nil {
		a.Config = &APIConfig{}
	}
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
		Name: a.Name, Connection: a.Connection, API: a.Protocol, Config: marshalConfig(a.Config),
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

// ListAPIs returns every provider account row.
func (m *Manager) ListAPIs(ctx context.Context) ([]API, error) {
	rows, err := m.store.ListAPIs(ctx)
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
	spec, err := validateProvider(existing.Protocol)
	if err != nil {
		return API{}, err
	}
	existing.Connection = providerBaseURL(spec, existing.Connection)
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
		Name: existing.Name, Connection: existing.Connection, API: existing.Protocol,
		Config: marshalConfig(existing.Config),
	}, a.ExpectedUpdatedAt)
	if err != nil {
		if errors.Is(err, storage.ErrConflict) {
			conflict := &apperr.ConflictError{Entity: "api"}
			if current, getErr := m.GetAPI(ctx, id); getErr == nil {
				conflict.Current = current
			}
			return API{}, conflict
		}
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
// The connection type is the connection's own setting; an empty type falls
// back to the first type the parent protocol supports (chat when possible).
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
	spec, err := validateProvider(parent.Protocol)
	if err != nil {
		return Connection{}, err
	}
	c.Type = defaultConnectionType(spec, c.Type)
	if !validType(c.Type) {
		return Connection{}, fmt.Errorf("%w: connection type %q must be one of %s",
			apperr.ErrValidation, c.Type, strings.Join(spec.ConnectionTypes, ", "))
	}
	if !providerSupportsType(spec, c.Type) {
		return Connection{}, fmt.Errorf("%w: protocol %q does not support %q connections",
			apperr.ErrValidation, parent.Protocol, c.Type)
	}
	// Provider is the optional aggregate-router selector, not an account
	// label; blank means auto routing and must not inherit the API name.
	if err := validateProviderConfig(parent.Protocol, c.Config); err != nil {
		return Connection{}, err
	}
	if m.imageDefaults != nil && IsImageConnectionType(c.Type) {
		if c.Config == nil {
			c.Config = &ConnectionConfig{}
		}
		seedImageDefaults(c.Config, m.imageDefaults(ctx))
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
	m.notifyConnections()
	return connectionFromRecord(row), nil
}

// MaterializeImageDefaults backfills empty image fields on existing image and
// multimodal connections. It is a one-time sweep at space open: present values
// and focus keys are user overrides. A malformed row is logged and skipped so
// one legacy connection cannot block the profile.
func (m *Manager) MaterializeImageDefaults(ctx context.Context) (int, error) {
	if m.imageDefaults == nil {
		return 0, nil
	}
	defaults := m.imageDefaults(ctx)
	conns, err := m.ListConnections(ctx, "")
	if err != nil {
		return 0, err
	}
	changed := 0
	for _, c := range conns {
		if !IsImageConnectionType(c.Type) {
			continue
		}
		cfg := c.Config
		if cfg == nil {
			cfg = &ConnectionConfig{}
		}
		if !seedImageDefaults(cfg, defaults) {
			continue
		}
		if err := validateConfig(c.Type, cfg); err != nil {
			log.Printf("api: connection %d: skip image defaults: %v", c.ID, err)
			continue
		}
		if _, err := m.store.UpdateConnection(ctx, c.ID, storage.ConnectionRecord{
			Type: c.Type, Name: c.Name, Provider: c.Provider, APIID: c.APIID,
			Config: marshalConfig(cfg),
		}, ""); err != nil {
			log.Printf("api: connection %d: materialize image defaults: %v", c.ID, err)
			continue
		}
		changed++
	}
	return changed, nil
}

// MaterializeScrollDefaults copies a legacy profile budget/cache into every
// chat-capable connection that has no config.scroll. It runs once at space open;
// existing connection blocks are user-owned and never overwritten. The copy
// emits one KindConnections so open Scroll engines rebuild.
func (m *Manager) MaterializeScrollDefaults(ctx context.Context, budget defaults.ConnectionBudget, cache defaults.ScrollCache) (int, error) {
	budget = normalizeLegacyBudget(budget)
	conns, err := m.ListConnections(ctx, "")
	if err != nil {
		return 0, err
	}
	changed := 0
	for _, c := range conns {
		if !IsChatConnectionType(c.Type) {
			continue
		}
		if c.Config != nil && c.Config.Scroll != nil {
			continue
		}
		cfg := c.Config
		if cfg == nil {
			cfg = &ConnectionConfig{}
		}
		cfg.Scroll = &defaults.ConnectionScroll{Budget: budget, Cache: cache}
		if err := validateConfig(c.Type, cfg); err != nil {
			log.Printf("api: connection %d: skip scroll defaults: %v", c.ID, err)
			continue
		}
		if _, err := m.store.UpdateConnection(ctx, c.ID, storage.ConnectionRecord{
			Type: c.Type, Name: c.Name, Provider: c.Provider, APIID: c.APIID,
			Config: marshalConfig(cfg),
		}, ""); err != nil {
			log.Printf("api: connection %d: materialize scroll defaults: %v", c.ID, err)
			continue
		}
		changed++
	}
	if changed > 0 {
		m.notifyConnections()
	}
	return changed, nil
}

// normalizeLegacyBudget keeps the one-time scroll copy writable: a legacy
// Advanced block without all three shares is treated as Simple, matching the
// runtime fallback. New writes still reject incomplete Advanced shares.
func normalizeLegacyBudget(b defaults.ConnectionBudget) defaults.ConnectionBudget {
	if !strings.EqualFold(strings.TrimSpace(b.Mode), "advanced") {
		return b
	}
	if b.Shares.Reserved == nil || b.Shares.Verbatim == nil || b.Shares.Compression == nil ||
		*b.Shares.Reserved+*b.Shares.Verbatim+*b.Shares.Compression > 1 {
		b.Mode = "simple"
		b.Shares = defaults.BudgetShares{}
	}
	return b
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
			return Connection{}, fmt.Errorf("%w: connection type %q must be one of chat, image, multimodal, image_textgen",
				apperr.ErrValidation, c.Type)
		}
		existing.Type = c.Type
	}
	if c.Name != "" {
		existing.Name = strings.TrimSpace(c.Name)
	}
	// Provider is optional and editable; an empty value clears the
	// aggregate-router selector (auto routing).
	existing.Provider = strings.TrimSpace(c.Provider)
	if c.APIID != 0 {
		if _, err := m.GetAPI(ctx, c.APIID); err != nil {
			return Connection{}, err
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
	if err := validateProviderConfig(parent.Protocol, existing.Config); err != nil {
		return Connection{}, err
	}
	row, err := m.store.UpdateConnection(ctx, id, storage.ConnectionRecord{
		Type: existing.Type, Name: existing.Name, Provider: existing.Provider, APIID: existing.APIID,
		Config: marshalConfig(existing.Config),
	}, c.ExpectedUpdatedAt)
	if err != nil {
		if errors.Is(err, storage.ErrConflict) {
			conflict := &apperr.ConflictError{Entity: "connection"}
			if current, getErr := m.GetConnection(ctx, id); getErr == nil {
				conflict.Current = current
			}
			return Connection{}, conflict
		}
		return Connection{}, err
	}
	m.notifyConnections()
	return connectionFromRecord(row), nil
}

// DeleteConnection removes a connection row.
func (m *Manager) DeleteConnection(ctx context.Context, id int64) error {
	if err := m.store.DeleteConnection(ctx, id); err != nil {
		return err
	}
	m.notifyConnections()
	return nil
}

// ResolveAPI folds an api row into a dialable target without any
// downstream connection choices (no type/model/params/tokenizer). Model
// listing and other api-level probes use this.
func (m *Manager) ResolveAPI(ctx context.Context, apiID int64) (ResolvedConnection, error) {
	a, err := m.GetAPI(ctx, apiID)
	if err != nil {
		return ResolvedConnection{}, err
	}
	spec, err := validateProvider(a.Protocol)
	if err != nil {
		return ResolvedConnection{}, err
	}
	spec = refineProvider(spec, providerBaseURL(spec, a.Connection))
	ep := EndpointConfig{}
	if a.Config != nil {
		ep = a.Config.Endpoint
	}
	base, source, clientIP, err := resolveEndpoint(ctx, a.Protocol, providerBaseURL(spec, a.Connection), ep)
	if err != nil {
		return ResolvedConnection{}, err
	}
	rc := ResolvedConnection{
		APIID:             a.ID,
		API:               a.Protocol,
		EffectiveProvider: effectiveProviderKey(spec, a.Protocol),
		Provider:          a.Name,
		Connection:        base,
		ChatPath:          spec.DefaultChatPath,
		ModelsPath:        spec.DefaultModelsPath,
		ImagePath:         spec.DefaultImagePath,
		AuthScheme:        a.Config.AuthScheme(),
		Headers:           make(map[string]string),
		EndpointMode:      normalizedEndpoint(ep).Mode,
		EndpointSource:    source,
		ClientIP:          clientIP,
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
	spec = refineProvider(spec, providerBaseURL(spec, a.Connection))
	if !providerSupportsType(spec, c.Type) {
		return ResolvedConnection{}, fmt.Errorf("%w: protocol %q does not support %q connections",
			apperr.ErrValidation, a.Protocol, c.Type)
	}
	ep := EndpointConfig{}
	if a.Config != nil {
		ep = a.Config.Endpoint
	}
	base, source, clientIP, err := resolveEndpoint(ctx, a.Protocol, providerBaseURL(spec, a.Connection), ep)
	if err != nil {
		return ResolvedConnection{}, err
	}
	providerName := a.Name
	if providerName == "" {
		providerName = c.Provider
	}
	rc := ResolvedConnection{
		ID:                c.ID,
		Type:              c.Type,
		Name:              c.Name,
		Provider:          providerName,
		UpstreamProvider:  strings.TrimSpace(c.Provider),
		ProviderSticky:    c.Config != nil && c.Config.ProviderSticky,
		APIID:             a.ID,
		API:               a.Protocol,
		EffectiveProvider: effectiveProviderKey(spec, a.Protocol),
		Connection:        base,
		ChatPath:          spec.DefaultChatPath,
		ModelsPath:        ModelsPathFor(spec, c.Type),
		ImagePath:         spec.DefaultImagePath,
		AuthScheme:        a.Config.AuthScheme(),
		Headers:           make(map[string]string),
		EndpointMode:      normalizedEndpoint(ep).Mode,
		EndpointSource:    source,
		ClientIP:          clientIP,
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
		rc.PartySpecialized = c.Config.PartySpecialized
		rc.Scroll = c.Config.Scroll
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
	a := API{ID: r.ID, Name: strings.TrimSpace(r.Name), Connection: r.Connection, Protocol: r.API, UpdatedAt: r.UpdatedAt}
	if len(r.Config) > 0 {
		a.Config = new(APIConfig)
		_ = json.Unmarshal(r.Config, a.Config)
	}
	if a.Name == "" {
		a.Name = a.Protocol
	}
	return a
}

func connectionFromRecord(r storage.ConnectionRecord) Connection {
	c := Connection{ID: r.ID, Type: r.Type, Name: r.Name, Provider: r.Provider, APIID: r.APIID, UpdatedAt: r.UpdatedAt}
	if len(r.Config) > 0 {
		c.Config = new(ConnectionConfig)
		_ = json.Unmarshal(r.Config, c.Config)
	}
	return c
}
