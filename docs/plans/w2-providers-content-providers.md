# W2 providers: frozen contracts

**Parent:** [w2-providers-content.md](w2-providers-content.md). **Design:** [providers.md](../../server/docs/providers.md), [security.md](../../server/docs/security.md).

## 1. Profile migration v2 tables (provider share)

Frozen DDL (appended to profile tier migration 2 together with library and UI-state tables):

```sql
CREATE TABLE secret (
  name TEXT PRIMARY KEY,
  account TEXT NOT NULL DEFAULT '',
  nonce BLOB NOT NULL,
  ciphertext BLOB NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE api_config (
  id TEXT PRIMARY KEY,
  protocol TEXT NOT NULL,
  base_url TEXT NOT NULL,
  endpoint_mode TEXT NOT NULL CHECK (endpoint_mode IN ('api', 'fixed', 'client')),
  fixed_host TEXT NOT NULL DEFAULT '',
  fixed_port INTEGER NOT NULL DEFAULT 0,
  auth_mode TEXT NOT NULL CHECK (auth_mode IN ('bearer', 'x-api-key', 'header')),
  auth_header TEXT NOT NULL DEFAULT '',
  secret_name TEXT NOT NULL DEFAULT '',
  extra_headers_json TEXT NOT NULL DEFAULT '{}',
  max_concurrency INTEGER NOT NULL DEFAULT 1 CHECK (max_concurrency >= 1),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX idx_api_config_secret ON api_config(secret_name);

CREATE TABLE connection (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  type TEXT NOT NULL CHECK (type IN ('chat', 'image')),
  api_id TEXT NOT NULL REFERENCES api_config(id) ON DELETE RESTRICT,
  model TEXT NOT NULL,
  tokenizer TEXT NOT NULL DEFAULT '',
  context_size INTEGER NOT NULL CHECK (context_size > 0),
  options_json TEXT NOT NULL DEFAULT '{}',
  provider_config_json TEXT NOT NULL DEFAULT '{}',
  extra_headers_json TEXT NOT NULL DEFAULT '{}',
  max_concurrency INTEGER NOT NULL DEFAULT 1 CHECK (max_concurrency >= 1),
  scroll_json TEXT NOT NULL DEFAULT '{}',
  cache_hints_json TEXT NOT NULL DEFAULT '{}',
  party_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX idx_connection_api ON connection(api_id);
```

- Owner: `provider` writes `api_config`, `connection`; `secrets` writes `secret` (including encryption metadata in real columns; no plaintext ever stored).
- All updates use revision CAS (`WHERE revision = ?`, `revision = revision + 1`, `updated_at = now`); stale -> `apperr.Conflict` carrying current row. Deletes are guarded by references (`api_config` referenced by `connection`; `secret` referenced by `api_config`).
- `context_size` is required positive at API and DB; no hidden fallback. `type` closed set `chat|image`; `tts` is a future variant.

## 2. `secrets` package

```go
type Manager struct { ... }
func New(db *storage.DB, keyPath string, clock func() time.Time) (*Manager, error) // loads 32-byte key or creates 0600 file; wrong size/read error fails
type SecretInfo struct { Name, Account string; CreatedAt, UpdatedAt, Revision int64 }
type ReferenceChecker interface { SecretReferenced(ctx context.Context, name string) (bool, error) }
func (m *Manager) Set(ctx context.Context, name, plaintext, account string) (SecretInfo, error) // trim name; normalize account lowercase [a-z0-9]*; AES-256-GCM random nonce per write; upsert bump revision
func (m *Manager) List(ctx context.Context) ([]SecretInfo, error) // metadata only, sorted by name
func (m *Manager) Get(ctx context.Context, name string) (SecretInfo, error)
func (m *Manager) Decrypt(ctx context.Context, name string) (plaintext string, account string, err error) // missing -> not_found; tamper/wrong key -> not_configured explicit decrypt error (never garbage)
func (m *Manager) Delete(ctx context.Context, name string, refs ReferenceChecker) error // refs nil or referenced -> apperr.Conflict/busy; missing -> not_found
```

- `provider.Manager` implements `secrets.ReferenceChecker` by checking `api_config.secret_name = ?` (one tx read); wiring sets `secrets.Manager.References` (or passes checker at Delete). Key path is injectable for tests.
- No plaintext in logs, listings, errors, or snapshots returned to clients.

## 3. `api` protocol and transport layer

```go
type Registry struct { ... }
func NewRegistry() *Registry
func (r *Registry) Register(p Protocol) error // duplicate/empty name rejected
func (r *Registry) Get(name string) (Protocol, bool)
func DefaultRegistry() *Registry // exactly openai, openrouter, nanogpt, koboldcpp

type Endpoint struct { Mode string; BaseURL, Host string; Port int; ClientIP string; ClientPort int }
type Auth struct { Mode, Header, Value string } // Value resolved from secret at call time
type Request struct {
    Kind string // chat | models | health | providers
    Stream bool
    Model string
    Messages []Message
    Typed map[string]any        // typed options (chat/image) after normalization
    Params map[string]any       // explicit passthrough extension params
    ProviderRouting map[string]any // protocol-owned allow/order/fallback
    RawRequest json.RawMessage  // explicit raw body seam (D-083); wins per merge order
}
type StreamEvent struct { Kind string /* text|reasoning|usage|error|done */; Text string; Usage any; Err *UpstreamError }
type UpstreamError struct { Status int; Code, Message, Type string; Body string }
```

Contracts:

- **Protocol ownership:** each protocol owns request body framing, streaming parse, model listing, health check, and upstream provider listing when supported. Unknown protocol on write is rejected by `provider` (no silent OpenAI). Read paths never default an unknown stored protocol.
- **Transport path (one implementation in `api`):** builds URL from endpoint mode (`api` stored base URL; `fixed` host/port; `client` requesting client IP/port), applies auth (`bearer`, `x-api-key`, explicit header), merges body in order typed fields -> explicit params extension -> provider routing object -> raw request JSON, sets headers (`Content-Type`, protocol headers, connection extra header/API extra headers). Extra header keys/values validated; forbidden headers (`Host`, `Content-Length`, hop-by-hop) rejected.
- **Streaming parse:** tolerant SSE parser handles keepalives/comments, multi-line `data:`, `[DONE]`, reasoning/usage aliases (e.g. `reasoning_content`/`reasoning`, `usage` tails), in-band error payloads as typed upstream errors, and rejects non-SSE 200 bodies for chat streams. Partial parse failures are typed upstream errors, never partial text committed as success.
- **Timeouts:** header/idle/overall timeouts bounded by context/config (constructor options); timeout yields typed upstream error and closes body.
- **Model listing/health:** `GET <base>/models` per protocol (protocol may adapt path/parse); health uses model listing or lightweight call; upstream provider list for routing is protocol-specific (openrouter/nanogpt support; others return empty supported list).
- **Wire quirks oracle:** legacy `api/{transport.go,openai.go,kobold.go,providers.go,upstream_providers.go,types.go}` and their tests are targeted behavior oracles for request framing, SSE aliases, kobold framing, error parsing; copy behavior, not structure.

## 4. `provider` package

```go
type ProviderConfig struct { ... } // JSON shape stored in connection.provider_config_json (routing allow/order/fallback, sticky provider fields)
type ChatOptions struct { Temperature *float64; TopP *float64; TopK *int; MaxTokens *int; MaxCompletionTokens *int; FrequencyPenalty *float64; PresencePenalty *float64; Seed *int64; Stop []string; Reasoning *string; ReasoningEffort *string; Thinking *bool; IncludeReasoning *bool; ExtraParams map[string]any }
type ImageOptions struct { ... } // typed image option schema (strict; unknown keys rejected)
type API struct { ID, Protocol, BaseURL, EndpointMode, FixedHost string; FixedPort int; AuthMode, AuthHeader, SecretName string; ExtraHeaders map[string]string; MaxConcurrency int; CreatedAt, UpdatedAt, Revision int64 }
type Connection struct { ID, Name, Type, APIID, Model, Tokenizer string; ContextSize int; Options any; ProviderConfig ProviderConfig; ExtraHeaders map[string]string; MaxConcurrency int; Scroll map[string]any; CacheHints CacheHints; Party map[string]any; CreatedAt, UpdatedAt, Revision int64 }
type CacheHints struct { TTLSeconds *int64; DeathSeconds *int64; PreviousResponseID string /* auto|on|off */; PromptCacheKey string /* auto|on|off */ }
type ConnectionSnapshot struct {
    ID, Type, Model string
    ProviderIdentityKey string
    Protocol string
    APIID string
    Endpoint api.Endpoint
    SecretAccount string
    ContextSize int
    TokenizerName string
    Options map[string]any      // normalized typed options
    ProviderConfig ProviderConfig
    ExtraHeaders map[string]string
    Scroll map[string]any       // connection scroll override block (W3 owns interpretation)
    CacheHints CacheHints
    Party map[string]any
    MaxConcurrency int
}
type Manager struct { ... }
func New(db *storage.DB, sec *secrets.Manager, reg *api.Registry, models *modelinfo.Service, tok *tokenizer.Factory, clock func() time.Time) *Manager
// CRUD:
func (m *Manager) CreateAPI(ctx, in APIInput) (API, error)
func (m *Manager) GetAPI(ctx, id string) (API, error)
func (m *Manager) ListAPIs(ctx) ([]API, error)
func (m *Manager) UpdateAPI(ctx, id string, expectedRevision int64, patch APIPatch) (API, error)
func (m *Manager) DeleteAPI(ctx, id string) error // blocked while connections reference (Conflict)
func (m *Manager) CreateConnection(ctx, in ConnectionInput) (Connection, error)
func (m *Manager) GetConnection(ctx, id string) (Connection, error)
func (m *Manager) ListConnections(ctx, apiID string) ([]Connection, error)
func (m *Manager) UpdateConnection(ctx, id string, expectedRevision int64, patch ConnectionPatch) (Connection, error)
func (m *Manager) DeleteConnection(ctx, id string) error
// Runtime:
func (m *Manager) ResolveConnection(ctx, id string) (ConnectionSnapshot, error)
func (m *Manager) ListAPIModels(ctx, apiID string) (ModelsResult, error) // protocol list + modelinfo enrichment + warnings
func (m *Manager) TestConnection(ctx, id string) (HealthResult, error)
func (m *Manager) ListAPIProviders(ctx, apiID string) ([]api.ProviderInfo, error)
func (m *Manager) SecretReferenced(ctx, name string) (bool, error)
func (m *Manager) EffectiveConcurrency(api API, conn Connection) int // min(api.MaxConcurrency, conn.MaxConcurrency)
```

- **Validation:** protocol must be registered; base URL valid http(s) URL for `api` mode; `fixed` host+port valid; `client` mode accepted only for protocols that support it; auth header required when mode `header`; secret_name must exist when non-empty; extra headers validated; `max_concurrency >= 1`; model non-empty; type in `chat|image`; context_size > 0; tokenizer name valid or empty; options parsed by one typed schema per type with unknown keys rejected; `max_tokens`/`max_completion_tokens` merge into one canonical output cap (`MaxTokens`), conflict rule: if both supplied, max completion token canonicalized to `MaxTokens` and the duplicate cleared; `extra_params` explicit object only; scroll/cache hints/party JSON must be JSON objects with known top-level `CacheHints` enum values validated (`auto|on|off`); W3 supplies stricter scroll-block validation later.
- **Provider identity key:** `sha256` hex over canonical lines: `"cd-provider-v1"`, protocol, normalized base URL (trim trailing slash for `api`; `fixed:<host>:<port>`; `client`), referenced secret account label (empty if none; never secret plaintext), model, and canonical JSON of cache-affecting request shape. Cache-affecting set = provider routing object + explicit reasoning/effort/thinking flags (`reasoning`, `reasoning_effort`, `effort`, `thinking`, `include_reasoning`, `verbosity`). Sampling-only fields (`temperature`, `top_p`, `top_k`, `frequency_penalty`, `presence_penalty`, `min_p`, `seed`, `stop`, `max_tokens`) are excluded. Connection row id/name are excluded. Reverting a reasoning option restores the original key.
- **Snapshots:** `ResolveConnection` decrypts secret reference only to build transport config? No: snapshot carries secret account and lets transport/caller resolve secret at execution; plaintext never stored in snapshot/listings. Settings snapshotted per job by caller (W5 admission contract).
- **Delete rules:** API delete blocked while connections reference; deleting a secret blocked while APIs reference; deleting a connection returns success even if future chat refs (W4 adds guard hook seam).

## 5. `modelinfo` and `tokenizer`

```go
// modelinfo
type Entry struct { Provider, Model string; ContextWindow int64; MaxOutput int64; Capabilities []string; Raw map[string]any }
type Status struct { FetchedAt int64; Source string; Error string; Refreshing bool }
type Service struct { ... }
func New(dataDir string, client *http.Client, clock func() time.Time) *Service // cache file under <dataDir>/cache/modelinfo/litellm.json
func (s *Service) Start() // background refresh; never blocks
func (s *Service) Close()
func (s *Service) Lookup(provider, model string) (Entry, bool) // precedence: exact "provider/model" key, exact "model", base before provider suffix
func (s *Service) Status() Status
func (s *Service) Refresh(ctx) error // 24h TTL; failure preserves prior cache and records Error; success writes atomically
func (s *Service) UpstreamCatalog(ctx, apiID string, fetch func(ctx) ([]string, error)) ([]string, error) // cached per API, same TTL/fallback

// tokenizer
type Counter interface { Count(text string) int; Encoding() string }
type Factory struct { ... } // shares lazy encoding tables across connections
func NewFactory() *Factory
func (f *Factory) ForConnection(connName, model string) Counter // explicit connection tokenizer -> model-name inference -> default "cl100k_base" BPE -> rune-count fallback
```

- LiteLLM URL is a protocol/modelinfo constant derived from the configured snapshot origin (`modelinfo.LiteLLMSource`); tests inject an `httptest` server via an unexported/constructor option seams; no real network in tests.
- Unknown models return explicit absence (no fabricated number); `Lookup` never panics on malformed cache; corrupt cache is ignored/rewritten on refresh.
- Tokenizer counts are connection-specific; BPE load failure degrades to rune counts; encoding label reports the fallback name (e.g., `rune`).

## 6. Routes (`httpapi/provider_routes.go`)

All session access unless noted; strict JSON decode; DTO files in `httpapi/provider_dto.go`.

| Method / path | Request | Response |
|---|---|---|
| `GET /secrets` | `NoRequest` | `{secrets:[{name,account,created_at,updated_at,revision}]}` |
| `PUT /secrets/{name}` | `{value, account?}` | `{secret:{name,account,created_at,updated_at,revision}}` |
| `DELETE /secrets/{name}` | `Empty` | `Empty` (409 conflict if referenced) |
| `GET /apis` | `NoRequest` | `{apis:[API]}` |
| `POST /apis` | `APIInput` | `{api:API}` |
| `GET /apis/{id}` | `NoRequest` | `{api:API}` |
| `PATCH /apis/{id}` | `{expected_revision, protocol?, base_url?, endpoint_mode?, fixed_host?, fixed_port?, auth_mode?, auth_header?, secret_name?, extra_headers?, max_concurrency?}` | `{api:API}` |
| `DELETE /apis/{id}` | `{expected_revision}` | `Empty` (409 conflict if referenced) |
| `GET /apis/{id}/connections` | `NoRequest` | `{connections:[Connection]}` |
| `GET /apis/{id}/models` | `NoRequest` | `{models:[ModelInfo], warnings:[]string}` |
| `GET /apis/{id}/providers` | `NoRequest` | `{providers:[{id,name?,description?}]}` |
| `GET /connections` | `NoRequest` (optional `?api_id=`) | `{connections:[Connection]}` |
| `POST /connections` | `ConnectionInput` | `{connection:Connection}` |
| `GET /connections/{id}` | `NoRequest` | `{connection:Connection}` |
| `PATCH /connections/{id}` | `{expected_revision, ...nullable fields}` | `{connection:Connection}` |
| `DELETE /connections/{id}` | `{expected_revision}` | `Empty` |
| `POST /connections/{id}/test` | `Empty` | `{ok, latency_ms, error?}` |
| `GET /models/lookup` | `NoRequest` (`?provider=&model=`) | `{found, entry?, warnings:[]string}` |

- Response DTOs never include secret plaintext; API/connection DTOs expose `secret_name` only (and account label via listing if needed).
- `ListAPIs`/`ListConnections` return empty arrays, never null.

## 7. Acceptance tests

- Secrets: key file created 0600, wrong-size key fails explicit; encrypt/decrypt round trip; tampered ciphertext explicit decrypt error; list has no plaintext; set bumps revision; delete blocked while referenced then succeeds; account normalization/name validation.
- Provider/transport: closed registry rejects unknown protocol write; default registry has four protocols; body merge precedence typed < params < routing < raw; auth modes set expected headers; extra/forbidden headers; SSE tolerates keepalive/reasoning/usage aliases and rejects non-SSE 200; in-band error -> typed upstream error; timeout -> upstream error; model list/health via `httptest`; kobold/openai framing tests restored from oracle quirks.
- Manager: strict option validation/rejection; max_tokens merge; context_size required >0; effective concurrency min; provider identity key stable across sampling changes, splits on reasoning/effort and routing, restores on revert, ignores connection id/name; API delete blocked by connection; secret delete blocked by API; CRUD CAS conflict returns current; snapshot excludes secret plaintext; ListAPIModels enrichment/warnings from modelinfo.
- Modelinfo/tokenizer: 24h TTL with fake clock, failed refresh keeps prior cache + Status.Error, atomic cache write, lookup precedence (exact provider/model, model, base before suffix), corrupt cache recovery; tokenizer explicit > inferred > default BPE > rune fallback and cached BPE tables.
- Routes (integration): strict decode/unknown field rejection, CAS conflict envelope, 404/409 mapping, docsgen route shapes non-empty.
