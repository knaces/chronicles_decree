# W2 providers, content, and libraries

**Status:** complete. Design pages own behavior; this plan owns W2 workstreams, shared-seam ownership, and phase boundaries.

**Design pages:** [providers.md](../../server/docs/providers.md), [libraries-sharing.md](../../server/docs/libraries-sharing.md), [defaults-seed.md](../../server/docs/defaults-seed.md), [configuration.md](../../server/docs/configuration.md), [security.md](../../server/docs/security.md), [storage.md](../../server/docs/storage.md), [http-api.md](../../server/docs/http-api.md). W1 contracts: [server-foundation.md](server-foundation.md). Roadmap: [implementation-roadmap.md](implementation-roadmap.md).

## 1. Scope

- **Provider stack:** protocol registry/transport/SSE (`api`), API/connection rows and snapshots (`provider`), encrypted secrets (`secrets`), model catalog cache/lookup (`modelinfo`), connection tokenizer (`tokenizer`).
- **Content libraries:** identity naming/versioning/fingerprint, import decision contract, universe/character/lorebook/promptbook/quick-reply entity managers, template catalogs, JSON/tar.zst bundles, shared drop folders.
- **Defaults:** shipped template catalogs under `server/defaults/universes` and `server/defaults/characters` (optional directories; strict validation when present); no config-catalog edits beyond shared-seam ownership.
- **Seams consumed by W3/W4/W5:** resolved connection snapshot with provider identity key and tokenizer; entity read APIs for cards/characters/lorebooks/promptbook/quick replies; template/bundle import decision contract.

### Non-goals

- No prompting/budget/cache assembly, lore evaluation, regex/macro/command semantics, or companion/compression worker (W3/W6).
- No chat tables/rows, extension store, jobs/streaming, image generation, media bytes/entity gallery storage, or TTS adapter (W4/W5; entity gallery routes are W5 `images-media` work).
- No provider tool calling, retrieval/vector search, legacy folder storage, legacy defaults content import, `bridge` endpoint mode, or OpenAI fallback on unknown write protocols.

## 2. Package map (`server/internal/`)

| Package | Owns | Depends on |
|---|---|---|
| `api` | Closed protocol registry (`openai`, `openrouter`, `nanogpt`, `koboldcpp`), HTTP transport path, auth header modes, body merge order, tolerant SSE parsing, timeouts, typed upstream errors, model listing, health, upstream provider listing | net/http only + apperr (no storage, no prompting) |
| `secrets` | Profile AES-256-GCM secret encryption, per-profile key file (`space.SecretKeyPath`), secret table writes, metadata-only listings, reference-checked delete | storage, apperr |
| `provider` | API/connection rows, validation, CAS CRUD, secret reference guard, typed options, provider identity key, connection snapshots, effective concurrency, health test | storage, apperr, `api`, `secrets`, `modelinfo`, `tokenizer` |
| `modelinfo` | LiteLLM snapshot cache (24h TTL, background refresh), upstream provider catalogs, lookup precedence, status | apperr, stdlib HTTP (own cache, no storage) |
| `tokenizer` | Connection counter resolution chain, lazy BPE table cache, rune fallback | `tiktoken-go` (pin already in `go.mod`) |
| `identity` | Date code, canonical names, display stripping, duplicate slot allocation, dotted version compare/upgrade, content fingerprint | apperr |
| `library` | Import modes/actions/decision/tally, unique name helper (pure primitives; no entity imports) | apperr |
| `catalog` | Template catalog loader/list/import, cross-entity import orchestration, bundle export/import service (imports entity managers + library + bundle) | library, identity, entity managers, bundle, sharing, storage, apperr |
| `universe` | Universe card CRUD (instructions, post instructions, scenarios/greetings, card regex, embedded lorebook entries, cast rows, extension definitions content, tags) | storage, identity, library, apperr |
| `character` | Character sheet CRUD (description, notes, extra entries, personality, example, party text, persona flag, tags) | storage, identity, library, apperr |
| `lorebook` | Profile user lorebooks (`home=user`) and entry CRUD; read adapters for shared entry shape | storage, identity, library, apperr |
| `promptbook` | Promptbook entry CRUD (name, placement, text, scopes, tags/version) | storage, identity, library, apperr |
| `quickreply` | Quick reply CRUD/order (name, shortcut uniqueness, text, category, position) | storage, identity, library, commands validation hook (W3), apperr |
| `bundle` | JSON bundle envelope and tar.zst container with manifest/checksums/limits/path safety | `klauspost/compress/zstd` (pin already in `go.mod`), identity, apperr |
| `sharing` | Shared drop-folder file listing/read with extension/size caps, no watcher | storage-adjacent filesystem, apperr |
| `httpapi/provider_routes.go`, `httpapi/library_routes.go` (+ DTO files) | W2 route registration, DTOs, handlers; no edits to W1 route functions | httpapi edge, space managers |

## 3. Shared seams (one writer each)

| Seam | Owner | Rule |
|---|---|---|
| `storage/schema.go` profile tier migration v2 (provider + library tables) | W2/W6 seam phase | DDL frozen in [w2-providers-content-providers.md](w2-providers-content-providers.md) and [w2-providers-content-libraries.md](w2-providers-content-libraries.md); W2/W6 packages never edit `storage` after the seam lands |
| `server/defaults/` loader + `server/defaults/configs/**` | W2 owns template-catalog loading in a new file; W3 owns `scroll.jsonc` and `compression`/`prompting` profile sections; W6 owns `app.jsonc` `companion` section | W2 adds no config-catalog keys (provider/connection settings are row data and profile config defaults arrive only when a design page declares a key); template dirs are optional and validated separately |
| `httpapi` W1 files (`server.go`, `registry.go`, `routes.go`, `dto.go`) | W6/W2 seam + integration phase | W2 adds only its own route/DTO files and exports `RegisterProviderRoutes`/`RegisterLibraryRoutes` |
| `space.Space`, `space/manager.go`, `seed` reset hooks, `cmd/chronicles`, `cmd/docsgen`, HTTP harness | Integration phase | W2 managers are constructed in `space.openLocked`; reset hooks registered there; one integration call wires route modules |
| W3 validation helpers (`promptscope`, `lore`, `commands`, `regex`) | W3 | W2 stores raw JSON shapes with strict envelope decoding and injects W3 validators at integration; W2 must not duplicate W3 default/spec rules |

## 4. Phases and delegation

| Phase | Work | Files (disjoint) |
|---|---|---|
| **S Seams** | Storage migration, httpapi route-module + stream seam, reset-hook seam | `server/internal/storage/schema.go` (+ storage helpers), `server/internal/httpapi/{registry.go,server.go,routes.go}`, `server/internal/seed/seed.go` |
| **P Providers** | `api`, `secrets`, `provider`, `modelinfo`, `tokenizer`, provider routes/DTOs, tests | `server/internal/{api,secrets,provider,modelinfo,tokenizer}/**`, `server/internal/httpapi/provider_*.go` |
| **L Libraries** | `identity`, `library`, `catalog`, entity packages, `bundle`, `sharing`, library routes/DTOs, tests | `server/internal/{identity,library,catalog,universe,character,lorebook,promptbook,quickreply,bundle,sharing}/**`, `server/internal/httpapi/library_*.go`, `server/defaults/universes/**`, `server/defaults/characters/**` |
| **I Integration** | Wire managers into `space`, reset hooks, `httpapi.Deps`/modules, `cmd/chronicles`, `cmd/docsgen`, harness tests, docsgen regenerate | `server/internal/space/**`, `server/internal/httpapi/harness_test.go` + new route tests, `server/cmd/chronicles/**`, `server/cmd/docsgen/**`, `docs/generated/**` |

Detailed contracts: [w2-providers-content-providers.md](w2-providers-content-providers.md), [w2-providers-content-libraries.md](w2-providers-content-libraries.md).

## 5. Verification

- Static: `go build ./...`, `go vet ./...` from `server/` (Windows prepend `C:\Program Files\Go\bin`).
- Scoped tests: `go test ./internal/{api,secrets,provider,modelinfo,tokenizer,identity,library,catalog,universe,character,lorebook,promptbook,quickreply,bundle,sharing} -v`; `go test ./internal/httpapi -run 'Provider|Library|Import' -v`.
- Catalog/seed: `go test ./internal/defaults ./internal/seed ./internal/space ./internal/config`.
- Docs gate: `go run ./cmd/docsgen -root .. -check` (regenerate with `go run ./cmd/docsgen -root ..`).
- Fixtures use `httptest` for protocols/modelinfo; no real network or provider credentials in tests.

## 6. Landed state

- Packages implemented under `server/internal/`: `api` (closed protocol registry + transport/SSE), `secrets` (AES-256-GCM + key file), `provider` (API/connection rows, strict options, CAS CRUD, provider identity key, snapshots, health/model listing), `modelinfo` (cached LiteLLM + upstream catalogs), `tokenizer` (BPE/rune resolution), `identity`, `library` (decision/tally/unique + strict JSON/ID helpers), `bundle` (JSON + tar.zst manifest/checksums/limits), `sharing`, `universe`, `character`, `lorebook`, `promptbook`, `quickreply`, `catalog` (templates + one-transaction import/export orchestration, optional asset port).
- Storage: profile tier migration 2 tables frozen in the phase contracts; `space` opens `Secrets`/`Providers`/`Universes`/`Characters`/`Lorebooks`/`Promptbook`/`QuickReplies`/`Catalog`/`Sharing`, registers provider/reset hooks (`keep_connections`/`keep_secrets` honored), and provides `SnapshotProfile`; `Options.ModelInfo`/`Tokenizer` shared caches supplied by cmd.
- HTTP: `httpapi/provider_*.go` and `httpapi/library_*.go` export route modules registered through `DefaultRouteModules`; `httpapi.Deps` carries `ModelInfo`; profile reset publishes UI-state reset; docsgen route/schema/database/defaults regenerated and `-check` passes.
- Shipped template catalogs populated under `server/defaults/universes/` (15 cards) and `server/defaults/characters/` (8 sheets), converted from the legacy default cards into the W2 strict `CardInput`/`SheetInput` shape and validated on space open (`TestShippedTemplatesLoadAndImport`).
- Cross-track seams: W3 validation helpers (`promptscope`, `lore`, `commands`, `regex` and promptbook placement) are wired through `space/entity_hooks.go`; remaining W2 seams are the W4 connection delete reference guard and W5 entity-media asset port (`catalog.AssetPort`) + asset cleaners; provider `ConnectionSnapshot.Counter` exposes the connection tokenizer for W3/W4; provider transport/modelinfo consume the `api` layer for W5 execution.
