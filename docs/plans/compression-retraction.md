# Browser compression worker retraction (frozen plan)

**Status:** ready (Wave C implementation plan; decision frozen in Wave B). **Decision:** retract the unimplemented browser compression worker. Server-side compression (LLMLingua-2 companion sidecar when healthy, else pure-Go heuristic) is the only compression path. Remove browser-only profile knobs, UI fields, and the browser-only HTTP lease/compressed-write routes; keep the server-internal lease/CAS pipeline and the profile opt-in/scan-threshold keys.

## Keep vs remove

- **Keep (server-consumed):** profile `compression.use_server`, `server_profile`, `server_rate`, `keep_turns`, `min_chars`; `server/internal/compress/**`, `chat/compress_store.go` methods, `space/compress_worker.go`, `compression_lease` table, `/compress` command, row-edit compression clears; profile catalog version bumps `"7"` -> `"8"`; app `limits.max_keep_turns`/`max_min_chars`.
- **Remove (browser-only):** profile keys `enabled`, `profile`, `rate`, `chunk_size`, `chunk_overlap`, `model`, `quantize`; UI browser fields/copy/validator/options; HTTP routes `POST/DELETE /chats/{id}/turns/{turnID}/compression-lease` and `PUT /chats/{id}/turns/{turnID}/compressed` plus their `PromptDeps` closures/handlers/DTOs (`PromptNoContent` only used there); route-table entries `chats.turns.compressionLease.acquire/release` and `chats.turns.compressed.write`; mock handlers/lease state/mock-smoke block; dead app `limits.max_chunk_size`/`max_chunk_overlap` validation + admin UI limit fields; docs/readme browser-worker claims.
- **No auto-migration (pre-1.0):** stale stored profile leaves fail read validation after schema drop; remediation is `POST /profile/seeds/reimport` unit `compression`, clearing stale leaves, or profile reset. Document this in the changelog/plan receipt; do not add silent migration shims.

## Server steps

1. `server/defaults/configs/profile.jsonc`: version `"7"` -> `"8"`; schema and default values drop browser keys, keep the 5 server keys; update comment. Optional cleanup in same change: remove dead `app.jsonc` `compression.server.limits.max_chunk_size`/`max_chunk_overlap` and dead validation in `compressor/config.go` + tests + `CompressionServerPage.vue` limit fields.
2. `server/internal/compressor/config.go`: trim comments to profile opt-in + scan thresholds; keep `ConfigFromEffective`/`SelectProvider` logic. Trim fixtures in `config_test.go`.
3. Remove HTTP lease/write routes: `httpapi/prompt_routes.go` (deps fields + registrations), `prompt_deps.go` closures, `prompt_handlers.go` handlers, `prompt_dto.go` DTOs (`PromptNoContent`), trim `prompt_test.go`/`prompt_deps_test.go`.
4. Tests: `defaults_test.go` version/provenance assertions, `httpapi/profile_test.go` catalog version `"8"`, keep `TestProfileCompressionOwnershipBoundary`; `space/compress_worker_test.go`, `chat/*`, `compress/*` stay compatible.
5. Regenerate docs: root `scripts/docs.ps1` (updates `docs/generated/{routes,api-requests,http-contract,defaults,defaults.md,...}`); verify `-Check`.

## UI steps

- `src/contracts/route-table.json`: remove the 3 routes; `npm run contracts:gen` regenerates `wire.generated.ts`.
- `scripts/mock-api.mjs`: remove the 3 handlers; keep `/compress` command and `writeCompressedRow`; prune unreachable lease state. `mock-smoke.mjs`: remove lease/write block (rewrite `/compress` no-op check via command), profile version `'8'`, assert `compression.server_profile === 'balanced'` instead of `compression.profile`.
- `CompressionPage.vue`: server-only profile fields: `Use server compression when allowed` (`use_server`), `Server profile` (`server_profile`), `Server rate` (`server_rate`), `Keep turns` (`keep_turns`), `Min chars` (`min_chars`), provenance/reset as before. Copy: compression runs server-side (LLMLingua-2 companion when available, otherwise heuristic); settings opt this profile in and tune scan thresholds within admin policy; server policy is admin-only. Remove browser draft keys/options/fields/quantize copy.
- `stores/settings-core.ts`: `CompressionSettingsValues` = kept 5 keys; `stores/settings.ts` generic compression methods unchanged; `settings-helpers.ts` tab description + `validateCompressionDraft` server-only (`server_rate` 0..1, `keep_turns`/`min_chars` ints >=0); `AccountPage.vue` copy remove "browser compression"; `CompressionServerPage.vue` remove chunk limit fields if app cleanup done.
- Tests: `settings-helpers.test.ts` validator cases, `settings-store.test.ts` fixture/patch, `sync/__tests__/transport.test.ts` remove/replace the `chats.turns.compressed.write` 204 example (route-table may have no `response:null` exemplar afterwards; adjust generic test), `sync/transport.ts:577` comment.

## Docs on implementation

- `server/docs/companion.md:19-20`: profile owns opt-in server options/scan thresholds; remove "shared with the browser worker" and dual-worker wording -> one server worker is sole writer via server-internal lease/CAS.
- `server/docs/configuration.md:49,56,78,85` (catalog v8; key list; future-hook cleanup), `server/docs/defaults-seed.md:7,57`, `server/docs/prompting-scroll.md:38-40,72` (compression uses chat-manager session-held wrappers; bus/lease wording server-only), `server/internal/companion/setup.go:297` copy, `readme.md:103`, `ui/default/docs/functional-spec.md:51,55`, `docs/dropped.md` add browser compression worker entry.

## Verification

- Server (from `server/`): `go build ./...`, `go vet ./...`, `go test ./internal/compressor ./internal/space ./internal/httpapi ./internal/chat ./internal/compress ./internal/defaults ./internal/config ./internal/seed ./cmd/chronicles ./cmd/docsgen -count=1`, full `go test ./internal/... -count=1`, root docs `scripts/docs.ps1 -Check`.
- UI (from `ui/default/`): `npm run contracts:gen`, `npm run verify`.
