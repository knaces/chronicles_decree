package provider

import (
	"context"
	"encoding/json"
	"maps"
	"net/url"
	"reflect"
	"slices"
	"strings"

	"github.com/google/uuid"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/storage"
)

// PortableAPI is the exported form of an API row. SecretName is a reference;
// secret values never leave the secrets manager.
type PortableAPI struct {
	Name           string            `json:"name"`
	Protocol       string            `json:"protocol"`
	BaseURL        string            `json:"base_url"`
	EndpointMode   string            `json:"endpoint_mode"`
	FixedHost      string            `json:"fixed_host,omitempty"`
	FixedPort      int               `json:"fixed_port,omitempty"`
	AuthMode       string            `json:"auth_mode"`
	AuthHeader     string            `json:"auth_header,omitempty"`
	SecretName     string            `json:"secret_name,omitempty"`
	ExtraHeaders   map[string]string `json:"extra_headers,omitempty"`
	MaxConcurrency int               `json:"max_concurrency"`
}

// PortableConnection is one connection bundle item with its API row. Omitted
// lists the credential-shaped headers and parameters left out of the export.
type PortableConnection struct {
	Name           string            `json:"name"`
	Type           string            `json:"type"`
	Model          string            `json:"model"`
	Tokenizer      string            `json:"tokenizer,omitempty"`
	ContextSize    int               `json:"context_size"`
	ListedContext  int               `json:"listed_context,omitempty"`
	Options        json.RawMessage   `json:"options,omitempty"`
	ProviderConfig json.RawMessage   `json:"provider_config,omitempty"`
	ExtraHeaders   map[string]string `json:"extra_headers,omitempty"`
	MaxConcurrency int               `json:"max_concurrency"`
	Scroll         json.RawMessage   `json:"scroll,omitempty"`
	Party          json.RawMessage   `json:"party,omitempty"`
	API            PortableAPI       `json:"api"`
	Omitted        []string          `json:"omitted,omitempty"`
}

// PreparedConnection is a validated import candidate.
type PreparedConnection struct {
	conn    Connection
	api     API
	omitted []string
	ownKey  bool
}

// WithOwnKey says that the stored secret the item names came with the same
// file, so it may be linked at the item's address.
func (p PreparedConnection) WithOwnKey() PreparedConnection {
	p.ownKey = true
	return p
}

// Name is the imported connection name.
func (p PreparedConnection) Name() string { return p.conn.Name }

// PublishChange reports a committed connection write made through ImportTx.
func (m *Manager) PublishChange(connectionID string) { m.publishChange(connectionID) }

// scrub copies headers without credential-shaped entries.
func scrub(prefix, authHeader string, headers map[string]string, omitted *[]string) map[string]string {
	out := map[string]string{}
	for _, name := range slices.Sorted(maps.Keys(headers)) {
		if api.LooksSecret(name, headers[name]) || (authHeader != "" && strings.EqualFold(name, authHeader)) {
			*omitted = append(*omitted, prefix+name)
			continue
		}
		out[name] = headers[name]
	}
	return out
}

func scrubParams(prefix string, params map[string]any, omitted *[]string) {
	for _, name := range slices.Sorted(maps.Keys(params)) {
		text, _ := params[name].(string)
		if nested, ok := params[name].(map[string]any); ok && !api.LooksSecret(name, "") {
			scrubParams(prefix+name+".", nested, omitted)
		} else if api.LooksSecret(name, text) {
			delete(params, name)
			*omitted = append(*omitted, prefix+name)
		}
	}
}

// scrubURL drops user info and credential-shaped query parameters.
func scrubURL(raw string, omitted *[]string) string {
	u, err := url.Parse(raw)
	if err != nil {
		return raw
	}
	changed := false
	if u.User != nil {
		u.User, changed = nil, true
		*omitted = append(*omitted, "api.base_url user info")
	}
	query := u.Query()
	for _, name := range slices.Sorted(maps.Keys(query)) {
		if api.LooksSecret(name, query.Get(name)) {
			query.Del(name)
			changed = true
			*omitted = append(*omitted, "api.base_url query "+name)
		}
	}
	if !changed {
		return raw
	}
	u.RawQuery = query.Encode()
	return u.String()
}

func portable(conn Connection, row API) (PortableConnection, error) {
	omitted := []string{}
	out := PortableConnection{
		Name: conn.Name, Type: conn.Type, Model: conn.Model, Tokenizer: conn.Tokenizer,
		ContextSize: conn.ContextSize, ListedContext: conn.ListedContext, MaxConcurrency: conn.MaxConcurrency,
		API: PortableAPI{
			Name: row.Name, Protocol: row.Protocol, BaseURL: scrubURL(row.BaseURL, &omitted),
			EndpointMode: row.EndpointMode, FixedHost: row.FixedHost, FixedPort: row.FixedPort,
			AuthMode: row.AuthMode, AuthHeader: row.AuthHeader, SecretName: row.SecretName,
			ExtraHeaders:   scrub("api.extra_headers.", row.AuthHeader, row.ExtraHeaders, &omitted),
			MaxConcurrency: row.MaxConcurrency,
		},
		ExtraHeaders: scrub("extra_headers.", row.AuthHeader, conn.ExtraHeaders, &omitted),
	}
	options := connectionOptionsMap(conn.Options)
	if params, ok := options["extra_params"].(map[string]any); ok {
		params = maps.Clone(params)
		scrubParams("options.extra_params.", params, &omitted)
		options = maps.Clone(options)
		if options["extra_params"] = params; len(params) == 0 {
			delete(options, "extra_params")
		}
	}
	for _, field := range []struct {
		dst *json.RawMessage
		src any
	}{{&out.Options, options}, {&out.ProviderConfig, conn.ProviderConfig}, {&out.Scroll, conn.Scroll}, {&out.Party, conn.Party}} {
		raw, err := json.Marshal(field.src)
		if err != nil {
			return PortableConnection{}, apperr.Internal(err)
		}
		*field.dst = raw
	}
	if len(omitted) > 0 {
		out.Omitted = omitted
	}
	return out, nil
}

// ExportConnection returns the portable form of one connection and its API.
func (m *Manager) ExportConnection(ctx context.Context, id string) (PortableConnection, error) {
	conn, err := m.GetConnection(ctx, id)
	if err != nil {
		return PortableConnection{}, err
	}
	row, err := m.GetAPI(ctx, conn.APIID)
	if err != nil {
		return PortableConnection{}, err
	}
	return portable(conn, row)
}

// PrepareImport applies the create validation to one bundle item.
func (m *Manager) PrepareImport(ctx context.Context, in PortableConnection) (PreparedConnection, error) {
	a := in.API
	row := API{
		Name: a.Name, Protocol: a.Protocol, BaseURL: a.BaseURL, EndpointMode: a.EndpointMode,
		FixedHost: a.FixedHost, FixedPort: a.FixedPort, AuthMode: a.AuthMode, AuthHeader: a.AuthHeader,
		SecretName: a.SecretName, ExtraHeaders: a.ExtraHeaders, MaxConcurrency: a.MaxConcurrency,
	}
	if err := validateAPIFields(ctx, m, &row); err != nil {
		return PreparedConnection{}, err
	}
	conn := Connection{
		Name: in.Name, Type: strings.ToLower(strings.TrimSpace(in.Type)), APIID: "pending",
		Model: in.Model, Tokenizer: in.Tokenizer, ContextSize: in.ContextSize, ListedContext: in.ListedContext,
		ExtraHeaders: in.ExtraHeaders, MaxConcurrency: in.MaxConcurrency,
	}
	var err error
	if conn.Options, err = parseConnectionOptions(conn.Type, in.Options); err != nil {
		return PreparedConnection{}, err
	}
	if conn.ProviderConfig, err = parseProviderConfig(in.ProviderConfig); err != nil {
		return PreparedConnection{}, err
	}
	if conn.Scroll, _, err = parseJSONObjectRaw(in.Scroll, "scroll"); err != nil {
		return PreparedConnection{}, err
	}
	if conn.Scroll, err = m.withOwnBudget(ctx, conn.Type, conn.Scroll); err != nil {
		return PreparedConnection{}, err
	}
	if conn.Party, err = parsePartyMap(in.Party); err != nil {
		return PreparedConnection{}, err
	}
	if err := validateConnectionFields(ctx, m, &conn); err != nil {
		return PreparedConnection{}, err
	}
	conn.ContextSize = m.HeldContextSize(row.Protocol, conn)
	return PreparedConnection{conn: conn, api: row, omitted: in.Omitted}, nil
}

// ImportOutcome is the result of one connection import.
type ImportOutcome struct {
	Action     library.Action
	ID         string
	Name       string
	Unresolved []string
}

// ImportTx applies the shared import decision to a prepared connection. Names
// match existing connections; unnamed connections are always added.
func (m *Manager) ImportTx(ctx context.Context, tx storage.Tx, p PreparedConnection, mode library.Mode) (ImportOutcome, error) {
	conns, err := queryAll(ctx, tx, `SELECT `+connectionColumns+` FROM connection ORDER BY created_at, id`, scanConnection)
	if err != nil {
		return ImportOutcome{}, err
	}
	apis, err := queryAll(ctx, tx, `SELECT `+apiColumns+` FROM api_config ORDER BY created_at, id`, scanAPI)
	if err != nil {
		return ImportOutcome{}, err
	}
	row := p.api
	var unresolved []string
	secretMissing := false
	if row.SecretName != "" {
		err := m.checkSecretExistsTx(ctx, tx, row.SecretName)
		if err != nil && !apperr.Is(err, apperr.CodeValidation) {
			return ImportOutcome{}, err
		}
		// A bundle picks both the secret name and the address, so a stored
		// secret is linked only where the user already sends it.
		secretMissing = err != nil || !p.ownKey && !slices.ContainsFunc(apis, func(a API) bool {
			return a.SecretName == row.SecretName && sameEndpoint(a, row)
		})
		if secretMissing {
			unresolved = append(unresolved, "secret \""+row.SecretName+"\" for api \""+row.Name+"\"")
		}
	}
	incoming, err := portable(p.conn, p.api)
	if err != nil {
		return ImportOutcome{}, err
	}
	// same compares portable forms; a missing secret also matches the empty
	// reference an earlier import left behind.
	same := func(conn Connection, apiRow API) (bool, error) {
		stored, err := portable(conn, apiRow)
		if err != nil {
			return false, err
		}
		want := incoming
		if secretMissing && stored.API.SecretName == "" {
			want.API.SecretName = ""
		}
		stored.Omitted, want.Omitted = nil, nil
		return reflect.DeepEqual(stored, want), nil
	}
	var existing *Connection
	identical := false
	for i := range conns {
		if p.conn.Name == "" || conns[i].Name != p.conn.Name {
			continue
		}
		j := slices.IndexFunc(apis, func(a API) bool { return a.ID == conns[i].APIID })
		if j < 0 {
			continue
		}
		match, err := same(conns[i], apis[j])
		if err != nil {
			return ImportOutcome{}, err
		}
		if existing == nil || match {
			existing, identical = &conns[i], match
		}
		if match {
			break
		}
	}
	decision, err := library.Resolve(existing != nil, identical, false, mode, func() (string, error) {
		return library.Unique(p.conn.Name, func(name string) bool {
			return slices.ContainsFunc(conns, func(c Connection) bool { return c.Name == name })
		}), nil
	})
	if err != nil {
		return ImportOutcome{}, err
	}
	out := ImportOutcome{Action: decision.Action, Name: p.conn.Name}
	if decision.Action == library.ActionSkipped || decision.Action == library.ActionDuplicate {
		out.ID = existing.ID
		return out, nil
	}
	apiID, err := m.importAPITx(ctx, tx, apis, row, secretMissing)
	if err != nil {
		return ImportOutcome{}, err
	}
	conn := p.conn
	conn.APIID = apiID
	now := m.nowMillis()
	conn.CreatedAt, conn.UpdatedAt, conn.Revision = now, now, 1
	if decision.Action == library.ActionRenamed {
		conn.Name = decision.Name
	}
	if decision.Action == library.ActionOverwritten {
		conn.ID, out.ID = existing.ID, existing.ID
		keep := p.omitted
		if !slices.ContainsFunc(apis, func(a API) bool { return a.ID == existing.APIID && sameEndpoint(a, row) }) {
			// The stored header values belong to another address.
			keep = nil
		}
		err = m.overwriteConnectionTx(ctx, tx, *existing, conn, keep)
	} else {
		conn.ID = uuid.NewString()
		out.ID = conn.ID
		err = m.insertConnectionTx(ctx, tx, conn)
	}
	if err != nil {
		return ImportOutcome{}, err
	}
	out.Name = conn.Name
	for _, name := range p.omitted {
		unresolved = append(unresolved, "omitted value \""+name+"\" for connection \""+conn.Name+"\"")
	}
	out.Unresolved = unresolved
	return out, nil
}

// sameEndpoint reports whether both rows send requests to the same address.
func sameEndpoint(a, b API) bool {
	var omitted []string
	return a.Protocol == b.Protocol && a.EndpointMode == b.EndpointMode &&
		a.FixedHost == b.FixedHost && a.FixedPort == b.FixedPort &&
		scrubURL(a.BaseURL, &omitted) == scrubURL(b.BaseURL, &omitted)
}

// importAPITx reuses an identical API row or inserts one. A secret this
// profile lacks, or does not already use at this address, is left unset for the
// user to assign.
func (m *Manager) importAPITx(ctx context.Context, tx storage.Tx, apis []API, row API, secretMissing bool) (string, error) {
	if secretMissing {
		row.SecretName = ""
	}
	want, err := portable(Connection{}, row)
	if err != nil {
		return "", err
	}
	for _, stored := range apis {
		have, err := portable(Connection{}, stored)
		if err != nil {
			return "", err
		}
		if reflect.DeepEqual(have.API, want.API) {
			return stored.ID, nil
		}
	}
	taken := func(name string) bool {
		return slices.ContainsFunc(apis, func(a API) bool { return a.Name == name })
	}
	if taken(row.Name) {
		row.Name = library.Unique(row.Name, taken)
	}
	now := m.nowMillis()
	row.ID, row.CreatedAt, row.UpdatedAt, row.Revision = uuid.NewString(), now, now, 1
	return row.ID, m.insertAPITx(ctx, tx, row)
}

// overwriteConnectionTx replaces a connection row, keeping the stored values of
// headers the export left out.
func (m *Manager) overwriteConnectionTx(ctx context.Context, tx storage.Tx, current, next Connection, omitted []string) error {
	headers := maps.Clone(next.ExtraHeaders)
	if headers == nil {
		headers = map[string]string{}
	}
	for _, name := range omitted {
		if header, ok := strings.CutPrefix(name, "extra_headers."); ok {
			header = api.CanonicalHeaderName(header)
			if value, kept := current.ExtraHeaders[header]; kept {
				headers[header] = value
			}
		}
	}
	next.ExtraHeaders = headers
	options, providerConfig, headersJSON, scroll, party, err := connectionJSON(next)
	if err != nil {
		return err
	}
	matched, err := storage.ExecCAS(ctx, tx, `UPDATE connection SET
		type = ?, api_id = ?, model = ?, tokenizer = ?, context_size = ?, listed_context = ?,
		options_json = ?, provider_config_json = ?, extra_headers_json = ?,
		max_concurrency = ?, scroll_json = ?, party_json = ?,
		updated_at = ?, revision = revision + 1
		WHERE id = ? AND revision = ?`,
		next.Type, next.APIID, next.Model, next.Tokenizer, next.ContextSize, next.ListedContext,
		options, providerConfig, headersJSON, next.MaxConcurrency, scroll, party,
		next.UpdatedAt, current.ID, current.Revision)
	if err == nil && !matched {
		return apperr.Conflict("connection revision conflict", nil)
	}
	return err
}

func queryAll[T any](ctx context.Context, tx storage.Tx, query string, scan func(storage.Row) (T, error)) ([]T, error) {
	rows, err := tx.Query(ctx, query)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []T
	for rows.Next() {
		item, err := scan(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, item)
	}
	return out, rows.Err()
}
