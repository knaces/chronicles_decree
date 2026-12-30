package provider

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/google/uuid"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chatgpt"
	"chronicles-decree/server/internal/modelinfo"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/secrets"
	"chronicles-decree/server/internal/storage"
	"chronicles-decree/server/internal/tokenizer"
	vals "chronicles-decree/server/internal/values"
)

const apiColumns = `id, name, protocol, base_url, endpoint_mode, fixed_host, fixed_port,
	auth_mode, auth_header, secret_name, extra_headers_json, max_concurrency,
	created_at, updated_at, revision`

const connectionColumns = `id, name, type, api_id, model, tokenizer, context_size, listed_context,
	options_json, provider_config_json, extra_headers_json, max_concurrency,
	scroll_json, party_json, created_at, updated_at, revision`

// ConnectionReferenceChecker reports whether other domain data (profile config,
// chat settings and party member connection ids) references a connection row.
// The tx form runs inside the provider write transaction on delete; checkers
// that must acquire other owners' locks (chat sessions) implement
// ConnectionReferencePreparer so those locks are acquired before the profile
// write transaction begins (lock order: chat session -> profile read, never
// provider write -> chat session).
type ConnectionReferenceChecker interface {
	ConnectionReferencedTx(ctx context.Context, tx storage.Tx, connectionID string) (bool, error)
}

// ConnectionReferenceGuard holds any pre-acquired external locks and reports
// references inside the provider write transaction.
type ConnectionReferenceGuard interface {
	ConnectionReferencedTx(ctx context.Context, tx storage.Tx, connectionID string) (bool, error)
	Close()
}

// ConnectionReferencePreparer acquires external-domain locks before the
// provider delete transaction starts.
type ConnectionReferencePreparer interface {
	PrepareConnectionReferences(ctx context.Context, connectionID string) (ConnectionReferenceGuard, error)
}

// Manager owns the api_config and connection tables and runtime resolution.
type Manager struct {
	db     *storage.DB
	sec    *secrets.Manager
	reg    *api.Registry
	models *modelinfo.Service
	tok    *tokenizer.Factory
	clock  func() time.Time
	client *api.Client
	// ChatGPT owns the sign-ins the chatgpt protocol pays with.
	ChatGPT              *chatgpt.Manager
	ConnectionReferences ConnectionReferenceChecker
	// ScrollDefaults reads the profile scroll block a new connection takes its
	// prompt split from. Nil copies nothing.
	ScrollDefaults   func(ctx context.Context) (*scroll.ConnectionScroll, error)
	notifyChange     func(connectionID string)
	showProviderText func(ctx context.Context) bool
	onCall           func(context.Context, CallReport)
	clientAddress    atomic.Pointer[string]
	// imageLists holds an imageListReading per model, see listedImage.
	imageLists sync.Map
}

// SetCallRecorder installs the receiver of one report per tagged
// provider call.
func (m *Manager) SetCallRecorder(fn func(context.Context, CallReport)) { m.onCall = fn }

// SetProviderTextPolicy installs the check that decides, per failure, whether
// this space's user may read the provider's own (redacted) error text. Without
// a policy only the status is shown.
func (m *Manager) SetProviderTextPolicy(fn func(ctx context.Context) bool) { m.showProviderText = fn }

// SetNotifier installs a nil-safe post-commit change callback fired after
// committed connection or API writes that may change a resolved connection
// identity. An empty connection id means every connection may be affected.
func (m *Manager) SetNotifier(fn func(connectionID string)) { m.notifyChange = fn }

func (m *Manager) publishChange(connectionID string) {
	if m != nil && m.notifyChange != nil {
		m.notifyChange(connectionID)
	}
}

// New builds a provider manager. The clock drives created/updated timestamps.
func New(db *storage.DB, sec *secrets.Manager, reg *api.Registry, models *modelinfo.Service, tok *tokenizer.Factory, clock func() time.Time) *Manager {
	if clock == nil {
		clock = time.Now
	}
	if reg == nil {
		reg = api.DefaultRegistry()
	}
	if tok == nil {
		tok = tokenizer.NewFactory()
	}
	return &Manager{
		ChatGPT: chatgpt.New(sec, clock),
		db:      db,
		sec:     sec,
		reg:     reg,
		models:  models,
		tok:     tok,
		clock:   clock,
		client:  api.NewClient(api.Options{}),
	}
}

func (m *Manager) nowMillis() int64 {
	return m.clock().UTC().UnixMilli()
}

func scanAPI(row storage.Row) (API, error) {
	var out API
	var headersJSON string
	if err := row.Scan(
		&out.ID, &out.Name, &out.Protocol, &out.BaseURL, &out.EndpointMode,
		&out.FixedHost, &out.FixedPort, &out.AuthMode, &out.AuthHeader,
		&out.SecretName, &headersJSON, &out.MaxConcurrency,
		&out.CreatedAt, &out.UpdatedAt, &out.Revision,
	); err != nil {
		return API{}, err
	}
	headers, err := unmarshalStringMap(headersJSON)
	if err != nil {
		return API{}, fmt.Errorf("provider: decode api extra headers: %w", err)
	}
	out.ExtraHeaders = headers
	return out, nil
}

func scanConnection(row storage.Row) (Connection, error) {
	var out Connection
	var optionsJSON, providerConfigJSON, headersJSON, scrollJSON, partyJSON string
	if err := row.Scan(
		&out.ID, &out.Name, &out.Type, &out.APIID, &out.Model, &out.Tokenizer,
		&out.ContextSize, &out.ListedContext, &optionsJSON, &providerConfigJSON, &headersJSON,
		&out.MaxConcurrency, &scrollJSON, &partyJSON,
		&out.CreatedAt, &out.UpdatedAt, &out.Revision,
	); err != nil {
		return Connection{}, err
	}
	options, err := unmarshalObject(optionsJSON)
	if err != nil {
		return Connection{}, fmt.Errorf("provider: decode connection options: %w", err)
	}
	providerConfig, err := parseProviderConfig(json.RawMessage(providerConfigJSON))
	if err != nil {
		return Connection{}, fmt.Errorf("provider: decode connection provider_config: %w", err)
	}
	headers, err := unmarshalStringMap(headersJSON)
	if err != nil {
		return Connection{}, fmt.Errorf("provider: decode connection extra headers: %w", err)
	}
	scroll, err := unmarshalObject(scrollJSON)
	if err != nil {
		return Connection{}, fmt.Errorf("provider: decode connection scroll: %w", err)
	}
	party, err := unmarshalObject(partyJSON)
	if err != nil {
		return Connection{}, fmt.Errorf("provider: decode connection party: %w", err)
	}
	out.Options = options
	out.ProviderConfig = providerConfig
	out.ExtraHeaders = headers
	out.Scroll = scroll
	out.Party = party
	return out, nil
}

func validateHost(host string) error {
	host = strings.TrimSpace(host)
	if host == "" {
		return errors.New("fixed_host is required")
	}
	if strings.ContainsAny(host, "/\\?#@ \t\r\n") {
		return errors.New("fixed_host must be a host name or IP address")
	}
	if strings.Contains(host, ":") && !strings.Contains(host, "::") {
		return errors.New("fixed_host must not include a port")
	}
	return nil
}

func validateAPIFields(ctx context.Context, m *Manager, a *API) error {
	a.Name = strings.TrimSpace(a.Name)
	if a.Name == "" {
		return apperr.Validation("name is required", "name")
	}
	protocol, ok := m.reg.Get(a.Protocol)
	if !ok {
		return apperr.Validation("unknown protocol", a.Protocol)
	}
	a.Protocol = protocol.Name()
	if a.Protocol == api.ProtocolChatGPT {
		// The sign-in is for this address only, so it is no choice.
		a.EndpointMode, a.BaseURL, a.AuthMode = "api", m.ChatGPT.Endpoints.API, "bearer"
	}
	a.BaseURL = strings.TrimSpace(a.BaseURL)
	a.EndpointMode = strings.ToLower(strings.TrimSpace(a.EndpointMode))
	switch a.EndpointMode {
	case "api":
		u, err := url.Parse(a.BaseURL)
		if err != nil || u.Scheme == "" || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") {
			return apperr.Validation("base_url must be a valid http(s) URL", "base_url")
		}
	case "fixed":
		a.FixedHost = strings.TrimSpace(a.FixedHost)
		if err := validateHost(a.FixedHost); err != nil {
			return apperr.Validation("invalid fixed endpoint", err.Error())
		}
		if a.FixedPort < 1 || a.FixedPort > 65535 {
			return apperr.Validation("invalid fixed endpoint", "fixed_port must be in 1..65535")
		}
	default:
		return apperr.Validation("invalid endpoint_mode", "endpoint_mode must be api or fixed")
	}
	a.AuthMode = strings.ToLower(strings.TrimSpace(a.AuthMode))
	switch a.AuthMode {
	case "bearer", "x-api-key":
		a.AuthHeader = ""
	case "header":
		a.AuthHeader = strings.TrimSpace(a.AuthHeader)
		if a.AuthHeader == "" {
			return apperr.Validation("auth_header is required when auth_mode is header", "auth_header")
		}
		if err := api.ValidateHeaders(map[string]string{a.AuthHeader: ""}); err != nil {
			return apperr.Validation("invalid auth_header", err.Error())
		}
	default:
		return apperr.Validation("invalid auth_mode", "auth_mode must be bearer, x-api-key, or header")
	}
	a.SecretName = strings.TrimSpace(a.SecretName)
	if a.SecretName != "" && chatgpt.IsSecret(a.SecretName) != (a.Protocol == api.ProtocolChatGPT) {
		return apperr.Validation("A ChatGPT sign-in and a key cannot stand in for each other", "secret_name")
	}
	headers, err := validateExtraHeaders(a.ExtraHeaders)
	if err != nil {
		return err
	}
	a.ExtraHeaders = headers
	if a.MaxConcurrency < 0 {
		return apperr.Validation("max_concurrency must be >= 0 (0 = no limit)", "max_concurrency")
	}
	return nil
}

func validateConnectionFields(ctx context.Context, m *Manager, c *Connection) error {
	c.Type = strings.ToLower(strings.TrimSpace(c.Type))
	if err := validateConnectionType(c.Type); err != nil {
		return err
	}
	c.Name = strings.TrimSpace(c.Name)
	c.APIID = strings.TrimSpace(c.APIID)
	if c.APIID == "" {
		return apperr.Validation("api_id is required", "api_id")
	}
	c.Model = strings.TrimSpace(c.Model)
	if c.Model == "" {
		return apperr.Validation("model is required", "model")
	}
	tokenizerName, err := validateTokenizerName(c.Tokenizer)
	if err != nil {
		return err
	}
	c.Tokenizer = tokenizerName
	if c.ContextSize <= 0 {
		return apperr.Validation("context_size must be > 0", "context_size")
	}
	if c.ListedContext < 0 {
		return apperr.Validation("listed_context must be >= 0 (0 = not listed)", "listed_context")
	}
	if c.MaxConcurrency < 0 {
		return apperr.Validation("max_concurrency must be >= 0 (0 = no limit)", "max_concurrency")
	}
	headers, err := validateExtraHeaders(c.ExtraHeaders)
	if err != nil {
		return err
	}
	c.ExtraHeaders = headers
	if c.Scroll == nil {
		c.Scroll = map[string]any{}
	}
	party, err := canonicalPartyMap(c.Party)
	if err != nil {
		return err
	}
	c.Party = party
	if _, err := decodeConnectionScroll(c.Scroll); err != nil {
		return err
	}
	return nil
}

// checkConnectionAPITx refuses a connection whose API is missing or cannot do
// what the connection is for.
func (m *Manager) checkConnectionAPITx(ctx context.Context, tx storage.Tx, conn Connection) error {
	var name string
	err := tx.QueryRow(ctx, `SELECT protocol FROM api_config WHERE id = ?`, conn.APIID).Scan(&name)
	if errors.Is(err, storage.ErrNoRows) {
		return apperr.Validation("api not found", "api_id")
	}
	if err != nil {
		return err
	}
	if protocol, ok := m.reg.Get(name); ok && api.OnlyImages(protocol) && conn.Type != "image" {
		return apperr.Validation("This API makes pictures only. Choose Image as the kind of connection", "type")
	}
	if protocol, ok := m.reg.Get(name); ok && api.OnlyChats(protocol) && conn.Type != "chat" {
		return apperr.Validation("This API answers chats only. Choose Chat as the kind of connection", "type")
	}
	if name == api.ProtocolComfyUI && conn.Model == api.WorkflowModel && connectionOptionsMap(conn.Options)["workflow"] == nil {
		return apperr.Validation("Choose a model, or add a workflow that names one", "model")
	}
	return nil
}

func (m *Manager) checkSecretExistsTx(ctx context.Context, tx storage.Tx, secretName string) error {
	if strings.TrimSpace(secretName) == "" {
		return nil
	}
	if m.sec == nil {
		return apperr.Internal(errors.New("provider: secrets manager is not configured"))
	}
	if _, err := m.sec.GetTx(ctx, tx, secretName); err != nil {
		if apperr.Is(err, apperr.CodeNotFound) {
			return apperr.Validation("secret not found", "secret_name")
		}
		return err
	}
	return nil
}

// CreateAPI inserts one API row after strict validation.
func (m *Manager) CreateAPI(ctx context.Context, in APIInput) (API, error) {
	candidate := API{
		ID:             uuid.NewString(),
		Name:           in.Name,
		Protocol:       in.Protocol,
		BaseURL:        in.BaseURL,
		EndpointMode:   in.EndpointMode,
		FixedHost:      in.FixedHost,
		FixedPort:      in.FixedPort,
		AuthMode:       in.AuthMode,
		AuthHeader:     in.AuthHeader,
		SecretName:     in.SecretName,
		ExtraHeaders:   vals.CloneMapNonNil(in.ExtraHeaders),
		MaxConcurrency: in.MaxConcurrency,
	}
	if err := validateAPIFields(ctx, m, &candidate); err != nil {
		return API{}, err
	}
	now := m.nowMillis()
	candidate.CreatedAt = now
	candidate.UpdatedAt = now
	candidate.Revision = 1
	err := m.db.Write(ctx, func(tx storage.Tx) error {
		return m.insertAPITx(ctx, tx, candidate)
	})
	if err != nil {
		if _, ok := apperr.From(err); ok {
			return API{}, err
		}
		return API{}, apperr.Internal(err)
	}
	m.publishChange("")
	return candidate, nil
}

// GetAPI returns one API row.
func (m *Manager) GetAPI(ctx context.Context, id string) (API, error) {
	var out API
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		row := tx.QueryRow(ctx, `SELECT `+apiColumns+` FROM api_config WHERE id = ?`, id)
		apiRow, err := scanAPI(row)
		if errors.Is(err, storage.ErrNoRows) {
			return apperr.NotFound("api not found")
		}
		if err != nil {
			return err
		}
		out = apiRow
		return nil
	})
	if err != nil {
		if _, ok := apperr.From(err); ok {
			return API{}, err
		}
		if errors.Is(err, storage.ErrNoRows) {
			return API{}, apperr.NotFound("api not found")
		}
		return API{}, apperr.Internal(err)
	}
	return out, nil
}

// ListAPIs returns all API rows ordered by creation.
func (m *Manager) ListAPIs(ctx context.Context) ([]API, error) {
	out := []API{}
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		rows, err := tx.Query(ctx, `SELECT `+apiColumns+` FROM api_config ORDER BY created_at, id`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			apiRow, err := scanAPI(rows)
			if err != nil {
				return err
			}
			out = append(out, apiRow)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, apperr.Internal(err)
	}
	return out, nil
}

// UpdateAPI applies a partial patch with revision CAS.
func (m *Manager) UpdateAPI(ctx context.Context, id string, expectedRevision int64, patch APIPatch) (API, error) {
	current, err := m.GetAPI(ctx, id)
	if err != nil {
		return API{}, err
	}
	if expectedRevision != current.Revision {
		return API{}, apperr.Conflict("api revision conflict", current)
	}
	candidate := current
	candidate.ExtraHeaders = vals.CloneMapNonNil(current.ExtraHeaders)
	if patch.Name != nil {
		candidate.Name = *patch.Name
	}
	if patch.Protocol != nil {
		candidate.Protocol = *patch.Protocol
	}
	if patch.BaseURL != nil {
		candidate.BaseURL = *patch.BaseURL
	}
	if patch.EndpointMode != nil {
		candidate.EndpointMode = *patch.EndpointMode
	}
	if patch.FixedHost != nil {
		candidate.FixedHost = *patch.FixedHost
	}
	if patch.FixedPort != nil {
		candidate.FixedPort = *patch.FixedPort
	}
	if patch.AuthMode != nil {
		candidate.AuthMode = *patch.AuthMode
	}
	if patch.AuthHeader != nil {
		candidate.AuthHeader = *patch.AuthHeader
	}
	if patch.SecretName != nil {
		candidate.SecretName = *patch.SecretName
	}
	if patch.ExtraHeaders != nil {
		candidate.ExtraHeaders = vals.CloneMapNonNil(patch.ExtraHeaders)
	}
	if patch.MaxConcurrency != nil {
		candidate.MaxConcurrency = *patch.MaxConcurrency
	}
	if err := validateAPIFields(ctx, m, &candidate); err != nil {
		return API{}, err
	}
	headersJSON, err := marshalJSONObject(candidate.ExtraHeaders)
	if err != nil {
		return API{}, apperr.Internal(err)
	}
	now := m.nowMillis()
	var updated API
	moved := false
	err = m.db.Write(ctx, func(tx storage.Tx) error {
		if err := m.checkSecretExistsTx(ctx, tx, candidate.SecretName); err != nil {
			return err
		}
		matched, err := storage.ExecCAS(ctx, tx, `UPDATE api_config SET
			name = ?, protocol = ?, base_url = ?, endpoint_mode = ?, fixed_host = ?, fixed_port = ?,
			auth_mode = ?, auth_header = ?, secret_name = ?, extra_headers_json = ?,
			max_concurrency = ?, updated_at = ?, revision = revision + 1
			WHERE id = ? AND revision = ?`,
			candidate.Name, candidate.Protocol, candidate.BaseURL, candidate.EndpointMode,
			candidate.FixedHost, candidate.FixedPort, candidate.AuthMode, candidate.AuthHeader,
			candidate.SecretName, headersJSON, candidate.MaxConcurrency, now,
			id, expectedRevision)
		if err != nil {
			return err
		}
		if !matched {
			row := tx.QueryRow(ctx, `SELECT `+apiColumns+` FROM api_config WHERE id = ?`, id)
			latest, scanErr := scanAPI(row)
			if errors.Is(scanErr, storage.ErrNoRows) {
				return apperr.NotFound("api not found")
			}
			if scanErr != nil {
				return scanErr
			}
			return apperr.Conflict("api revision conflict", latest)
		}
		if !sameEndpoint(current, candidate) {
			moved = true
			// Another service: what the old one listed says nothing about it.
			if _, err := tx.Exec(ctx, `UPDATE connection SET listed_context = 0 WHERE api_id = ?`, id); err != nil {
				return err
			}
		}
		row := tx.QueryRow(ctx, `SELECT `+apiColumns+` FROM api_config WHERE id = ?`, id)
		latest, scanErr := scanAPI(row)
		if scanErr != nil {
			return scanErr
		}
		updated = latest
		return nil
	})
	if err != nil {
		if _, ok := apperr.From(err); ok {
			return API{}, err
		}
		return API{}, apperr.Internal(err)
	}
	if moved && m.models != nil {
		m.models.RememberListed(id, nil)
	}
	m.publishChange("")
	return updated, nil
}

// DeleteAPI deletes an API row unless connections reference it.
func (m *Manager) DeleteAPI(ctx context.Context, id string) error {
	return m.deleteAPI(ctx, id, 0, false)
}

// DeleteAPIWithRevision deletes an API row with a revision precondition.
func (m *Manager) DeleteAPIWithRevision(ctx context.Context, id string, expectedRevision int64) error {
	return m.deleteAPI(ctx, id, expectedRevision, true)
}

func (m *Manager) deleteAPI(ctx context.Context, id string, expectedRevision int64, checkRevision bool) error {
	err := m.db.Write(ctx, func(tx storage.Tx) error {
		row := tx.QueryRow(ctx, `SELECT `+apiColumns+` FROM api_config WHERE id = ?`, id)
		current, err := scanAPI(row)
		if errors.Is(err, storage.ErrNoRows) {
			return apperr.NotFound("api not found")
		}
		if err != nil {
			return err
		}
		if checkRevision && current.Revision != expectedRevision {
			return apperr.Conflict("api revision conflict", current)
		}
		var refs int64
		if err := tx.QueryRow(ctx, `SELECT COUNT(*) FROM connection WHERE api_id = ?`, id).Scan(&refs); err != nil {
			return err
		}
		if refs > 0 {
			return apperr.Conflict("api is referenced by connections", nil)
		}
		res, err := tx.Exec(ctx, `DELETE FROM api_config WHERE id = ?`, id)
		if err != nil {
			return err
		}
		affected, err := res.RowsAffected()
		if err != nil {
			return err
		}
		if affected == 0 {
			return apperr.NotFound("api not found")
		}
		return nil
	})
	if err != nil {
		if _, ok := apperr.From(err); ok {
			return err
		}
		return apperr.Internal(err)
	}
	m.publishChange("")
	return nil
}

// CreateConnection inserts one connection row after strict validation.
func (m *Manager) CreateConnection(ctx context.Context, in ConnectionInput) (Connection, error) {
	candidate := Connection{
		ID:             uuid.NewString(),
		Name:           in.Name,
		Type:           in.Type,
		APIID:          in.APIID,
		Model:          in.Model,
		Tokenizer:      in.Tokenizer,
		ContextSize:    in.ContextSize,
		ExtraHeaders:   vals.CloneMapNonNil(in.ExtraHeaders),
		MaxConcurrency: in.MaxConcurrency,
		ListedContext:  in.ListedContext,
	}
	candidate.Type = strings.ToLower(strings.TrimSpace(candidate.Type))
	if err := validateConnectionType(candidate.Type); err != nil {
		return Connection{}, err
	}
	options, err := parseConnectionOptions(candidate.Type, in.Options)
	if err != nil {
		return Connection{}, err
	}
	providerConfig, err := parseProviderConfig(in.ProviderConfig)
	if err != nil {
		return Connection{}, err
	}
	scroll, _, err := parseJSONObjectRaw(in.Scroll, "scroll")
	if err != nil {
		return Connection{}, err
	}
	if _, err := decodeConnectionScroll(scroll); err != nil {
		return Connection{}, err
	}
	party, err := parsePartyMap(in.Party)
	if err != nil {
		return Connection{}, err
	}
	if scroll, err = m.withOwnBudget(ctx, candidate.Type, scroll); err != nil {
		return Connection{}, err
	}
	candidate.Options = options
	candidate.ProviderConfig = providerConfig
	candidate.Scroll = scroll
	candidate.Party = party
	if err := validateConnectionFields(ctx, m, &candidate); err != nil {
		return Connection{}, err
	}
	if err := m.holdContextSize(ctx, &candidate); err != nil {
		return Connection{}, err
	}
	now := m.nowMillis()
	candidate.CreatedAt = now
	candidate.UpdatedAt = now
	candidate.Revision = 1

	err = m.db.Write(ctx, func(tx storage.Tx) error {
		return m.insertConnectionTx(ctx, tx, candidate)
	})
	if err != nil {
		if _, ok := apperr.From(err); ok {
			return Connection{}, err
		}
		return Connection{}, apperr.Internal(err)
	}
	m.publishChange(candidate.ID)
	return candidate, nil
}

func (m *Manager) insertAPITx(ctx context.Context, tx storage.Tx, row API) error {
	headersJSON, err := marshalJSONObject(row.ExtraHeaders)
	if err != nil {
		return apperr.Internal(err)
	}
	if err := m.checkSecretExistsTx(ctx, tx, row.SecretName); err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `INSERT INTO api_config (`+apiColumns+`)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		row.ID, row.Name, row.Protocol, row.BaseURL, row.EndpointMode,
		row.FixedHost, row.FixedPort, row.AuthMode, row.AuthHeader,
		row.SecretName, headersJSON, row.MaxConcurrency,
		row.CreatedAt, row.UpdatedAt, row.Revision)
	return err
}

// connectionJSON encodes the object columns of a validated connection row.
func connectionJSON(row Connection) (options, providerConfig, headers, scroll, party string, err error) {
	encode := func(v any) string {
		out, encodeErr := marshalJSONObject(v)
		if encodeErr != nil && err == nil {
			err = apperr.Internal(encodeErr)
		}
		return out
	}
	options, providerConfig = encode(row.Options), encode(row.ProviderConfig)
	headers, scroll, party = encode(row.ExtraHeaders), encode(row.Scroll), encode(row.Party)
	return
}

func (m *Manager) insertConnectionTx(ctx context.Context, tx storage.Tx, row Connection) error {
	options, providerConfig, headers, scroll, party, err := connectionJSON(row)
	if err != nil {
		return err
	}
	if err := m.checkConnectionAPITx(ctx, tx, row); err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `INSERT INTO connection (`+connectionColumns+`)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		row.ID, row.Name, row.Type, row.APIID, row.Model, row.Tokenizer, row.ContextSize, row.ListedContext,
		options, providerConfig, headers, row.MaxConcurrency, scroll, party,
		row.CreatedAt, row.UpdatedAt, row.Revision)
	return err
}

// DuplicateConnection copies one connection row. The copy points at the same
// API row, so it shares that API's secret reference; no secret value is read.
// An empty name derives "<source name> (copy)", or stays empty.
func (m *Manager) DuplicateConnection(ctx context.Context, id, name string) (Connection, error) {
	name = strings.TrimSpace(name)
	copyID := uuid.NewString()
	now := m.nowMillis()
	var out Connection
	err := m.db.Write(ctx, func(tx storage.Tx) error {
		res, err := tx.Exec(ctx, `INSERT INTO connection (`+connectionColumns+`)
			SELECT ?, CASE WHEN ? <> '' THEN ? WHEN name <> '' THEN name || ' (copy)' ELSE '' END,
				type, api_id, model, tokenizer, context_size, listed_context, options_json, provider_config_json,
				extra_headers_json, max_concurrency, scroll_json, party_json, ?, ?, 1
			FROM connection WHERE id = ?`, copyID, name, name, now, now, id)
		if err != nil {
			return err
		}
		n, err := res.RowsAffected()
		if err != nil {
			return err
		}
		if n == 0 {
			return apperr.NotFound("connection not found")
		}
		out, err = scanConnection(tx.QueryRow(ctx, `SELECT `+connectionColumns+` FROM connection WHERE id = ?`, copyID))
		return err
	})
	if err != nil {
		if _, ok := apperr.From(err); ok {
			return Connection{}, err
		}
		return Connection{}, apperr.Internal(err)
	}
	m.publishChange(out.ID)
	return out, nil
}

// GetConnection returns one connection row.
func (m *Manager) GetConnection(ctx context.Context, id string) (Connection, error) {
	var out Connection
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		row := tx.QueryRow(ctx, `SELECT `+connectionColumns+` FROM connection WHERE id = ?`, id)
		conn, err := scanConnection(row)
		if errors.Is(err, storage.ErrNoRows) {
			return apperr.NotFound("connection not found")
		}
		if err != nil {
			return err
		}
		out = conn
		return nil
	})
	if err != nil {
		if _, ok := apperr.From(err); ok {
			return Connection{}, err
		}
		if errors.Is(err, storage.ErrNoRows) {
			return Connection{}, apperr.NotFound("connection not found")
		}
		return Connection{}, apperr.Internal(err)
	}
	return out, nil
}

// ListConnections lists all connections or those for one API.
func (m *Manager) ListConnections(ctx context.Context, apiID string) ([]Connection, error) {
	apiID = strings.TrimSpace(apiID)
	out := []Connection{}
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		var rows storage.Rows
		var err error
		if apiID == "" {
			rows, err = tx.Query(ctx, `SELECT `+connectionColumns+` FROM connection ORDER BY created_at, id`)
		} else {
			rows, err = tx.Query(ctx, `SELECT `+connectionColumns+` FROM connection WHERE api_id = ? ORDER BY created_at, id`, apiID)
		}
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			conn, err := scanConnection(rows)
			if err != nil {
				return err
			}
			out = append(out, conn)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, apperr.Internal(err)
	}
	return out, nil
}

// UpdateConnection applies a partial patch with revision CAS.
func (m *Manager) UpdateConnection(ctx context.Context, id string, expectedRevision int64, patch ConnectionPatch) (Connection, error) {
	current, err := m.GetConnection(ctx, id)
	if err != nil {
		return Connection{}, err
	}
	if expectedRevision != current.Revision {
		return Connection{}, apperr.Conflict("connection revision conflict", current)
	}
	candidate := current
	candidate.ExtraHeaders = vals.CloneMapNonNil(current.ExtraHeaders)
	if patch.Name != nil {
		candidate.Name = *patch.Name
	}
	if patch.Type != nil {
		candidate.Type = *patch.Type
	}
	if patch.APIID != nil {
		candidate.APIID = *patch.APIID
	}
	if patch.Model != nil {
		candidate.Model = *patch.Model
	}
	if patch.Tokenizer != nil {
		candidate.Tokenizer = *patch.Tokenizer
	}
	if patch.ContextSize != nil {
		candidate.ContextSize = *patch.ContextSize
	}
	if patch.MaxConcurrency != nil {
		candidate.MaxConcurrency = *patch.MaxConcurrency
	}
	if patch.ExtraHeaders != nil {
		candidate.ExtraHeaders = vals.CloneMapNonNil(patch.ExtraHeaders)
	}
	candidateType := strings.ToLower(strings.TrimSpace(candidate.Type))
	typeChanged := candidateType != strings.ToLower(strings.TrimSpace(current.Type))
	optionsJSON := ""
	if len(patch.Options) > 0 {
		options, err := parseConnectionOptions(candidateType, patch.Options)
		if err != nil {
			return Connection{}, err
		}
		candidate.Options = options
		optionsJSON, err = marshalJSONObject(options)
		if err != nil {
			return Connection{}, apperr.Internal(err)
		}
	} else if typeChanged {
		return Connection{}, apperr.Validation("invalid connection update",
			"options must be supplied when changing connection type")
	} else {
		raw, err := marshalJSONObject(candidate.Options)
		if err != nil {
			return Connection{}, apperr.Internal(err)
		}
		optionsJSON = raw
	}
	if len(patch.ProviderConfig) > 0 {
		cfg, err := parseProviderConfig(patch.ProviderConfig)
		if err != nil {
			return Connection{}, err
		}
		candidate.ProviderConfig = cfg
	}
	providerConfigJSON, err := marshalJSONObject(candidate.ProviderConfig)
	if err != nil {
		return Connection{}, apperr.Internal(err)
	}
	if len(patch.Scroll) > 0 {
		scroll, _, err := parseJSONObjectRaw(patch.Scroll, "scroll")
		if err != nil {
			return Connection{}, err
		}
		if candidate.Scroll, err = m.withOwnBudget(ctx, candidateType, scroll); err != nil {
			return Connection{}, err
		}
	}
	scrollRaw, err := marshalJSONObject(candidate.Scroll)
	if err != nil {
		return Connection{}, apperr.Internal(err)
	}
	if _, err := decodeConnectionScroll(candidate.Scroll); err != nil {
		return Connection{}, err
	}
	if len(patch.Party) > 0 {
		party, err := parsePartyMap(patch.Party)
		if err != nil {
			return Connection{}, err
		}
		candidate.Party = party
	}
	if patch.ListedContext != nil {
		candidate.ListedContext = *patch.ListedContext
	}
	if err := validateConnectionFields(ctx, m, &candidate); err != nil {
		return Connection{}, err
	}
	if patch.ListedContext == nil && (candidate.Model != current.Model || candidate.APIID != current.APIID) {
		candidate.ListedContext = 0 // it was listed for the other model
	}
	if err := m.holdContextSize(ctx, &candidate); err != nil {
		return Connection{}, err
	}
	partyRaw, err := marshalJSONObject(candidate.Party)
	if err != nil {
		return Connection{}, apperr.Internal(err)
	}
	headersJSON, err := marshalJSONObject(candidate.ExtraHeaders)
	if err != nil {
		return Connection{}, apperr.Internal(err)
	}
	now := m.nowMillis()
	var updated Connection
	err = m.db.Write(ctx, func(tx storage.Tx) error {
		if err := m.checkConnectionAPITx(ctx, tx, candidate); err != nil {
			return err
		}
		matched, err := storage.ExecCAS(ctx, tx, `UPDATE connection SET
			name = ?, type = ?, api_id = ?, model = ?, tokenizer = ?, context_size = ?, listed_context = ?,
			options_json = ?, provider_config_json = ?, extra_headers_json = ?,
			max_concurrency = ?, scroll_json = ?, party_json = ?,
			updated_at = ?, revision = revision + 1
			WHERE id = ? AND revision = ?`,
			candidate.Name, candidate.Type, candidate.APIID, candidate.Model, candidate.Tokenizer,
			candidate.ContextSize, candidate.ListedContext, optionsJSON, providerConfigJSON, headersJSON,
			candidate.MaxConcurrency, scrollRaw, partyRaw, now,
			id, expectedRevision)
		if err != nil {
			return err
		}
		if !matched {
			row := tx.QueryRow(ctx, `SELECT `+connectionColumns+` FROM connection WHERE id = ?`, id)
			latest, scanErr := scanConnection(row)
			if errors.Is(scanErr, storage.ErrNoRows) {
				return apperr.NotFound("connection not found")
			}
			if scanErr != nil {
				return scanErr
			}
			return apperr.Conflict("connection revision conflict", latest)
		}
		row := tx.QueryRow(ctx, `SELECT `+connectionColumns+` FROM connection WHERE id = ?`, id)
		latest, scanErr := scanConnection(row)
		if scanErr != nil {
			return scanErr
		}
		updated = latest
		return nil
	})
	if err != nil {
		if _, ok := apperr.From(err); ok {
			return Connection{}, err
		}
		return Connection{}, apperr.Internal(err)
	}
	m.publishChange(updated.ID)
	return updated, nil
}

// ResetTx deletes all connections and API configurations owned by provider
// inside tx.
func (m *Manager) ResetTx(ctx context.Context, tx storage.Tx) error {
	if _, err := tx.Exec(ctx, `DELETE FROM connection`); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `DELETE FROM api_config`)
	return err
}

// DeleteConnection deletes a connection row unconditionally.
func (m *Manager) DeleteConnection(ctx context.Context, id string) error {
	return m.deleteConnection(ctx, id, 0, false)
}

// DeleteConnectionWithRevision deletes a connection with a revision
// precondition.
func (m *Manager) DeleteConnectionWithRevision(ctx context.Context, id string, expectedRevision int64) error {
	return m.deleteConnection(ctx, id, expectedRevision, true)
}

func (m *Manager) deleteConnection(ctx context.Context, id string, expectedRevision int64, checkRevision bool) error {
	var guard ConnectionReferenceGuard
	if m.ConnectionReferences != nil {
		if preparer, ok := m.ConnectionReferences.(ConnectionReferencePreparer); ok {
			prepared, prepErr := preparer.PrepareConnectionReferences(ctx, id)
			if prepErr != nil {
				if _, ok := apperr.From(prepErr); ok {
					return prepErr
				}
				return apperr.Internal(prepErr)
			}
			guard = prepared
			if guard != nil {
				defer guard.Close()
			}
		}
	}
	checker := func(ctx context.Context, tx storage.Tx, target string) (bool, error) {
		if guard != nil {
			return guard.ConnectionReferencedTx(ctx, tx, target)
		}
		if m.ConnectionReferences == nil {
			return false, nil
		}
		return m.ConnectionReferences.ConnectionReferencedTx(ctx, tx, target)
	}
	deleted := false
	err := m.db.Write(ctx, func(tx storage.Tx) error {
		row := tx.QueryRow(ctx, `SELECT `+connectionColumns+` FROM connection WHERE id = ?`, id)
		current, scanErr := scanConnection(row)
		if errors.Is(scanErr, storage.ErrNoRows) {
			return apperr.NotFound("connection not found")
		}
		if scanErr != nil {
			return scanErr
		}
		if checkRevision && current.Revision != expectedRevision {
			return apperr.Conflict("connection revision conflict", current)
		}
		referenced, err := checker(ctx, tx, id)
		if err != nil {
			if _, ok := apperr.From(err); ok {
				return err
			}
			return apperr.Internal(err)
		}
		if referenced {
			return apperr.Conflict("connection is referenced", nil)
		}
		affected, err := tx.Exec(ctx, `DELETE FROM connection WHERE id = ? AND revision = ?`, id, current.Revision)
		if err != nil {
			return err
		}
		n, err := affected.RowsAffected()
		if err != nil {
			return err
		}
		if n == 0 {
			return apperr.Conflict("connection revision conflict", current)
		}
		deleted = true
		return nil
	})
	if err != nil {
		if _, ok := apperr.From(err); ok {
			return err
		}
		return apperr.Internal(err)
	}
	if deleted {
		m.publishChange(id)
	}
	return nil
}

// SecretReferenced reports whether any API row references a secret name.
func (m *Manager) SecretReferenced(ctx context.Context, name string) (bool, error) {
	var referenced bool
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		var err error
		referenced, err = m.SecretReferencedTx(ctx, tx, name)
		return err
	})
	if err != nil {
		return false, apperr.Internal(err)
	}
	return referenced, nil
}

// SecretReferencedTx reports whether any API row references a secret name
// inside the caller's transaction.
func (m *Manager) SecretReferencedTx(ctx context.Context, tx storage.Tx, name string) (bool, error) {
	var count int64
	if err := tx.QueryRow(ctx, `SELECT COUNT(*) FROM api_config WHERE secret_name = ?`, name).Scan(&count); err != nil {
		return false, err
	}
	return count > 0, nil
}

// ProviderIdentityKey hashes the canonical provider identity: version tag,
// protocol, normalized base URL, secret account label, model, and the
// cache-affecting request shape (routing + reasoning/effort/thinking flags).
func ProviderIdentityKey(api API, conn Connection, secretAccount string) string {
	routing := conn.ProviderConfig.RoutingMap()
	shape := map[string]any{}
	if len(routing) > 0 {
		shape["provider_routing"] = routing
	}
	options := connectionOptionsMap(conn.Options)
	extra, _ := options["extra_params"].(map[string]any)
	cacheKeys := []string{"reasoning", "reasoning_effort", "effort", "thinking", "include_reasoning", "verbosity"}
	cacheFlags := map[string]any{}
	for _, key := range cacheKeys {
		if value, ok := options[key]; ok && !isEmptyCacheValue(value) {
			cacheFlags[key] = value
		}
		if value, ok := extra[key]; ok && !isEmptyCacheValue(value) {
			cacheFlags[key] = value
		}
	}
	for key, value := range cacheFlags {
		shape[key] = value
	}
	shapeJSON, err := json.Marshal(shape)
	if err != nil {
		shapeJSON = []byte("{}")
	}

	h := sha256.New()
	line := func(value string) {
		_, _ = h.Write([]byte(value))
		_, _ = h.Write([]byte{'\n'})
	}
	line("cd-provider-v1")
	line(strings.ToLower(strings.TrimSpace(api.Protocol)))
	line(normalizedBase(api))
	line(strings.TrimSpace(secretAccount))
	line(strings.TrimSpace(conn.Model))
	line(string(shapeJSON))
	return hex.EncodeToString(h.Sum(nil))
}

func normalizedBase(api API) string {
	switch strings.ToLower(strings.TrimSpace(api.EndpointMode)) {
	case "fixed":
		return fmt.Sprintf("fixed:%s:%d", strings.TrimSpace(api.FixedHost), api.FixedPort)
	default:
		return strings.TrimRight(strings.TrimSpace(api.BaseURL), "/")
	}
}

// ConnectionCacheIdentity returns the provider cache identity for one
// connection row (same key the runtime snapshot uses). Missing API rows and
// missing secrets yield an empty identity so listing never fails on stale
// references; other storage errors propagate.
func (m *Manager) ConnectionCacheIdentity(ctx context.Context, conn Connection) (string, error) {
	apiRow, err := m.GetAPI(ctx, conn.APIID)
	if err != nil {
		if apperr.Is(err, apperr.CodeNotFound) {
			return "", nil
		}
		return "", err
	}
	account := ""
	if strings.TrimSpace(apiRow.SecretName) != "" {
		if m.sec == nil {
			return "", nil
		}
		info, err := m.sec.Get(ctx, apiRow.SecretName)
		if err != nil {
			if apperr.Is(err, apperr.CodeNotFound) {
				return "", nil
			}
			return "", err
		}
		account = info.Account
	}
	return ProviderIdentityKey(apiRow, conn, account), nil
}

func isEmptyCacheValue(value any) bool {
	switch v := value.(type) {
	case nil:
		return true
	case string:
		return strings.TrimSpace(v) == ""
	}
	return false
}

func connectionOptionsMap(options any) map[string]any {
	if options == nil {
		return map[string]any{}
	}
	if m, ok := options.(map[string]any); ok {
		if m == nil {
			return map[string]any{}
		}
		return m
	}
	return map[string]any{}
}

// CounterForConnection returns the token counter for a connection, or the
// default counter when connectionID is empty. It does not decrypt secrets.
func (m *Manager) CounterForConnection(ctx context.Context, connectionID string) (tokenizer.Counter, error) {
	id := strings.TrimSpace(connectionID)
	if id == "" {
		return m.tok.ForConnection("", ""), nil
	}
	conn, err := m.GetConnection(ctx, id)
	if err != nil {
		return nil, err
	}
	return m.tok.ForConnection(conn.Tokenizer, conn.Model), nil
}

// ModelLimits is the context window and largest answer of a connection's model;
// 0 when not known. The window its provider listed goes before the catalog's.
// Sound has no context window.
func (m *Manager) ModelLimits(protocol string, conn Connection) (window, maxOutput int) {
	if m.models != nil {
		entry, _ := m.models.Lookup(protocol, conn.Model)
		window, maxOutput = int(max(entry.ContextWindow, 0)), int(max(entry.MaxOutput, 0))
		if listed := m.models.Listed(conn.APIID, conn.Model).MaxOutput; listed > 0 {
			maxOutput = int(listed)
		}
	}
	if conn.ListedContext > 0 {
		window = conn.ListedContext
	}
	if conn.Type == "tts" || conn.Type == "music" || conn.Type == "embedding" {
		window = 0
	}
	return window, maxOutput
}

// HeldContextSize is the context size of a connection, never above what its
// model takes. Rows saved before the maximum was known can hold more.
func (m *Manager) HeldContextSize(protocol string, conn Connection) int {
	window, _ := m.ModelLimits(protocol, conn)
	return heldTo(conn.ContextSize, window)
}

// holdContextSize lowers a size above the model's known maximum before it is
// stored. It does not refuse it: the maximum comes from a catalog that may load
// or change later, and must not make a rename or an import fail.
func (m *Manager) holdContextSize(ctx context.Context, conn *Connection) error {
	row, err := m.GetAPI(ctx, conn.APIID)
	if apperr.Is(err, apperr.CodeNotFound) {
		return nil // the write itself reports the missing API
	}
	if err != nil {
		return err
	}
	conn.ContextSize = m.HeldContextSize(row.Protocol, *conn)
	return nil
}

// ResolveConnection builds a runtime snapshot without decrypting secrets.
func (m *Manager) ResolveConnection(ctx context.Context, id string) (ConnectionSnapshot, error) {
	conn, err := m.GetConnection(ctx, id)
	if err != nil {
		return ConnectionSnapshot{}, err
	}
	apiRow, err := m.GetAPI(ctx, conn.APIID)
	if err != nil {
		return ConnectionSnapshot{}, err
	}
	if err := validateStoredEndpointMode(apiRow); err != nil {
		return ConnectionSnapshot{}, err
	}
	if err := m.checkClientHost(apiRow); err != nil {
		return ConnectionSnapshot{}, err
	}
	account := ""
	if apiRow.SecretName != "" {
		if m.sec == nil {
			return ConnectionSnapshot{}, apperr.Internal(errors.New("provider: secrets manager is not configured"))
		}
		info, err := m.sec.Get(ctx, apiRow.SecretName)
		if err != nil {
			if apperr.Is(err, apperr.CodeNotFound) {
				return ConnectionSnapshot{}, apperr.NotConfigured(fmt.Sprintf("secret %q is not configured", apiRow.SecretName))
			}
			return ConnectionSnapshot{}, err
		}
		account = info.Account
	}
	options := connectionOptionsMap(conn.Options)
	extraHeaders := map[string]string{}
	for k, v := range apiRow.ExtraHeaders {
		extraHeaders[k] = v
	}
	for k, v := range conn.ExtraHeaders {
		extraHeaders[k] = v
	}
	scroll := vals.CloneMap(conn.Scroll)
	if scroll == nil {
		scroll = map[string]any{}
	}
	party := vals.CloneMap(conn.Party)
	if party == nil {
		party = map[string]any{}
	}
	window, _ := m.ModelLimits(apiRow.Protocol, conn)
	snap := ConnectionSnapshot{
		ID:                  conn.ID,
		Type:                conn.Type,
		Model:               conn.Model,
		ProviderIdentityKey: ProviderIdentityKey(apiRow, conn, account),
		Protocol:            apiRow.Protocol,
		APIID:               apiRow.ID,
		Endpoint:            m.endpointFor(apiRow),
		SecretName:          apiRow.SecretName,
		SecretAccount:       account,
		ContextSize:         conn.ContextSize,
		ModelWindow:         window,
		Counter:             m.tok.ForConnection(conn.Tokenizer, conn.Model),
		Options:             vals.CloneMap(options),
		ProviderConfig:      conn.ProviderConfig,
		ExtraHeaders:        extraHeaders,
		Scroll:              scroll,
		Party:               party,

		MaxConcurrency:    conn.MaxConcurrency,
		APIMaxConcurrency: apiRow.MaxConcurrency,
	}
	return snap, nil
}
