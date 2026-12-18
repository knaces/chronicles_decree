# Next wave: post-U parallel sessions

**Status:** complete (archived); S1-S6 landed; design-gated deferred items remain in the decision register. **Scope decided:** ready-now parallel wave (UI chat-scoped lorebooks, W5 server debt, W9 release assembly + packaging assets, Playwright happy-path smoke); W9 packaging assumes Linux installer/systemd + container + portable archives; design-ambiguous hidden affordances stay in the decision register below until their contracts are frozen.

**Coordination rule for parallel sessions:** each session owns only its listed files. Do not edit `docs/plans/PLAN.md`, `docs/plans/next-wave.md`, `docs/changelog/`, generated contract files, or another session's area while Wave 1 runs; the orchestrator/S6 batches those updates. Each session updates only the owning project docs named in its brief and reports touched files + verification in its receipt.

## Wave map

| Session | Scope | Primary area | Parallel with | State |
|---|---|---|---|---|
| **S1 UI-chat-lorebooks** | Chat-scoped lorebook store + sync reconciliation + starred/lore panels | `ui/default/src/{stores,sync,components}` | S2, S3, S4, S5 | `[x]` |
| **S2 Server-W5-debt** | Image action target-lock canonicalization + strict-decode/body-helper consolidation | `server/internal/{generation,images,httpapi,space}` | S1, S3, S4, S5 | `[x]` |
| **S3 W9-release-assembly** | Root build/dist assembly + single version owner | `scripts/build.*`, `server/docs/tooling.md` | S1, S2, S4, S5 | `[x]` |
| **S4 W9-packaging-assets** | Linux installer/systemd, container, release archives | `packaging/**` | S1, S2, S3, S5 | `[x]` |
| **S5 UI-playwright-smoke** | Pin Playwright + config + one happy-path spec against dev mock | `ui/default/{package.json,package-lock.json,playwright.config.ts,tests}` | S1, S2, S3, S4 | `[x]` |
| **S6 W9-cutover-finalize** | Integrate S3/S4, legacy removal, docs drift/finalize, final smoke/verify | root docs, `.gitignore`/`.rgignore`, CI, orchestrator files | after S1-S5 | `[x]` |
| **Deferred** | Design-gated hidden affordances in §Decision register | per-item owners below | after decisions | `[ ]` |

Wave 1 has no shared generated-contract edits and no new HTTP routes, so S1-S5 can run concurrently in one checkout if file ownership is respected.

## Frozen W9 contract (S3/S4 interface)

- `dist/<os>-<arch>/` is the release bundle tree: `chronicles` (or `chronicles.exe`), `VERSION` (single line), `defaults/` (copy of `server/defaults/`), `themes/default/` (default UI build with base `/`), `companion/` (companion sources + setup scripts needed to run the sidecar), and platform overlay files from `packaging/<os>/` when present.
- Default target matrix: `linux-amd64`, `windows-amd64`; container asset consumes `dist/linux-amd64/`. Additional targets may be passed via the existing `-Target`/`--target` flag.
- Root `scripts/build.{ps1,sh}` remains the single owner of server/UI builds, version stamping, `VERSION`, and `dist/<target>/` assembly. `packaging/` owns installers/container/archive assets and consumes `dist/<target>/`; it defines no product behavior.
- Version: `git describe --tags --always --dirty` or explicit `-Version`/`--version`; build stamps the binary and writes `VERSION`; script asserts binary `-version` equals `VERSION`. Do not create/push release tags without explicit user instruction.
- Required build inputs fail early with the missing path: UI project build, `server/defaults/`, companion sources/setup scripts. Platform overlay assets are copied when present and validated in S6.

## Session briefs

### S1 - UI chat-scoped lorebooks

**Purpose:** expose the existing server routes `GET/POST/PUT/DELETE /chats/{id}/lorebooks*` through one Pinia store + sync reconciliation so chat surfaces can manage chat-owned books and entries without profile-only assumptions. Server routes, contract entries, sync facade/rpc handlers, mock handlers, and starred coupling already exist; this is UI/sync work only.

**Acceptance:**
- New chat-scoped Pinia store exported from `src/stores/index.ts` (e.g. `src/stores/chatLorebooks.ts`, keyed chat/book) covering book list/create/update/delete and entry create/update/delete with `expected_revision` CAS, 409 conflict surfacing, 404 delete-as-success, per-chat loading/error state, and invalidation on chat open/switch/delete and after starred-note mutations.
- Entries load through `get` (`ChatLorebookResponse {book, entries?}`); there is no `entries.list` route. Entry updates send the full strict body `{expected_revision,key,position,spec}` required by the contract.
- Fix sync record scoping in `src/sync/rpc-methods.ts`: `chat_lorebook`/`chat_lorebook_entry` record replacement must be scoped to the requesting chat (the wire `ChatLorebook` has no `chat_id`, so keep chat scope in the client document/key or equivalent); deleting a book removes its entry records; `src/sync/resync.ts` `removeChatLocal` also clears these kinds; starred handlers and chat-lorebook handlers reconcile both sides of the mocked/server starred-entry coupling instead of leaving stale records.
- `StarredNotesPanel.vue`: attach picker includes chat + profile books, attaches with the right scope, resolves chat entries, and refreshes after starred edits. `LorePanel.vue`: resolves referenced chat books/entries. `LorebookSurface.vue`: exposes chat-context book management rather than only a library link. Reuse `LoreEntrySpecEditor.vue`, `useLorebookEntryDraft.ts`, and `lorebook-helpers.ts`; do not fork the spec editor. Keep `LorebookWorkspace.vue` profile-user-books-only unless an extracted shared surface is clearly needed.
- Tests: store CRUD/CAS/error paths, per-chat record scoping + delete cascade + resync cleanup, starred <-> chat-lorebook reconciliation, and panel attach/resolve behavior. `npm run verify` passes. Mock API already implements all 8 routes; add mock-smoke checks only if useful.

**Touched files:** `ui/default/src/stores/chatLorebooks.ts` (new), `ui/default/src/stores/index.ts`, `ui/default/src/sync/rpc-methods.ts`, `ui/default/src/sync/resync.ts`, optional `ui/default/src/sync/facade.ts`, `ui/default/src/components/surfaces/{StarredNotesPanel,LorePanel,LorebookSurface}.vue`, related tests under `ui/default/src/**/__tests__/`, `ui/default/docs/functional-spec.md`/`blueprint.md` status lines.

**Stop condition:** contract/mock mismatch discovered that requires new server routes or contract regeneration -> stop and report; do not add routes to `route-table.json`.

### S2 - Server W5 deferred debt

**Purpose:** close the two W5 debts with no new HTTP routes and no payload-shape changes.

**Work:**
- **(a) Canonical image action target locks:** one canonical lock resolver seam owned by `images` must produce identical `TargetLock`s for equivalent actions at action analysis/admission/guard/scheduler/job reporting. Any row in a variant group resolves to the group root (`variantRootTx` semantics) so `image.regenerate` on root/child and `image` actions naming root/child collide correctly. Absent/defaulted anchors canonicalize consistently with execution (`resolveAnchorTx` / `LatestBoundaryRowIDTx`) so equivalent anchors conflict and distinct anchors do not. Keep existing `JobResponse.TargetLock` shape; preserve conflict responses naming the live action/job. Current divergent sites: `internal/generation/actions.go:245-268`, `generation/manager.go:388,501-528`, `generation/scheduler.go:104-111`, `images/{store,validate,position,types}.go`, `space` wiring, `httpapi/action_dto.go` if needed.
- **(b) Shared strict-decode/raw-body helpers:** one shared raw-body/content-type helper in `httpapi` used by `entity_media_routes.go` (`parseEntityMediaUpload/readEntityMediaBody/parseEntityMediaRaw/parseEntityMediaMultipart`) and `library_routes.go` `importArchive` (same limits, 413 envelope, content-type/multipart behavior); route action payload strict decoding through an existing shared strict-JSON helper instead of ad hoc map round-trips; one image payload schema/validation owner shared by `generation/actions.go` and `images/types.go` so admission and image validation cannot drift. `decode.go` remains the strict JSON route decoder.
- Keep (a) and (b) sequential within this session because both touch `generation/actions.go` and `images/types.go`.

**Acceptance/tests:** regression tests for variant-group overlap (root vs child/source row) and default-vs-explicit anchor lock equivalence; existing image/generation conflict tests stay green; decode/body helper tests cover raw, multipart, archive upload, 413, unknown fields, trailing data, and image payload parity. Run `go build ./...`, `go vet ./...`, targeted `go test ./internal/generation ./internal/images ./internal/httpapi ./internal/space`, then `server/scripts/verify.*` including docsgen `-check` (no contract drift expected).

**Touched files:** `server/internal/images/**`, `server/internal/generation/{actions.go,manager.go,scheduler.go,types.go}`, `server/internal/space/*` wiring as needed, `server/internal/httpapi/{decode.go,entity_media_routes.go,library_routes.go,image_routes.go,action_dto.go}` and tests, `server/internal/library/library.go` only if reusing its strict decoder, `server/docs/{images-media,http-api}.md` if behavior wording needs clarification.

**Stop condition:** a fix would require changing route/request/response shapes or a new durable column -> stop and report.

### S3 - W9 release assembly + version owner

**Purpose:** turn the W0 server-only build script into the single root build/dist assembly owner defined in [tooling.md](../../../server/docs/tooling.md) and the frozen W9 contract above.

**Work:**
- Extend `scripts/build.ps1` and `scripts/build.sh` (mirrored behavior; logs to temp paths; no network) to build the server for `linux-amd64` and `windows-amd64` (`CGO_ENABLED=0`, version ldflags), build the default UI through its project script (`npm run build` in `ui/default/` with base `/`, never duplicating UI internals), copy `server/defaults/` -> `defaults/`, UI dist -> `themes/default/`, companion sources/setup scripts -> `companion/`, write `VERSION`, and assemble `dist/<os>-<arch>/`.
- Version is derived from `git describe --tags --always --dirty` or explicit flag; stamp binary + `VERSION` from one value; after build invoke the produced binary `-version` and fail if it does not equal `VERSION`.
- Fail early with the missing path for missing UI build/project, `server/defaults/`, or companion sources/setup scripts. Copy `packaging/<os>/` overlay files into the bundle when present (S4 creates them in parallel; do not require them in S3).
- Keep existing verify/docs scripts untouched; update `server/docs/tooling.md` only if command names/flags or staging steps need precision (design page remains the contract).

**Verification:** run the build for both targets into `dist/`; inspect required paths; assert `VERSION` equals each binary's `-version`; exercise missing-input fail-early paths (e.g. temp fixture/flag) without committing throwaway scripts; run root `scripts/verify.*` if scripts changed outside build. Do not create/push git tags.

**Touched files:** `scripts/build.ps1`, `scripts/build.sh`, `server/docs/tooling.md` (only if needed). Do not touch `packaging/` (S4), `scripts/verify*`, `docs/plans/PLAN.md`, or changelog.

### S4 - W9 packaging assets

**Purpose:** add real installer/container/release assets under `packaging/` consuming the frozen `dist/<target>/` contract; packaging defines no product rules.

**Work:**
- Linux install asset: `install.sh` + systemd unit that create a service user, install the `dist/linux-amd64/` bundle, create a private data directory, document env/flags precedence, and set the systemd restart policy; support a dry-run/check path for local verification.
- Container asset: Dockerfile + entrypoint consuming `dist/linux-amd64/` (document build context/command), persistence volume/data dir, env/flags passthrough, non-root/service-user behavior consistent with the installer; do not invent product defaults beyond deployment wiring.
- Portable archive asset: script that wraps `dist/<os>-<arch>/` into release archives under `dist/` (e.g. `chronicles-<version>-<target>.tar.gz` for linux, `.zip` for windows), preserving `VERSION`; lives under `packaging/`.
- `packaging/README.md` (or extend the folder docs within the <=25-line AGENTS limit: keep AGENTS concise and add README for details): build/package/install/container commands, inputs/outputs, env/flags precedence, `VERSION`/`-version` check.
- Do not edit root `scripts/build.*` (S3), server/UI source, or `docs/plans/PLAN.md`.

**Verification:** test assets against a fixture or current `dist/<target>/` tree (hand-built is fine until S3 merges); check installer dry-run/shell syntax, systemd unit syntax, archive contents/`VERSION`, container build if a Docker daemon is available (bounded, not required; document result), and fail behavior on missing bundle inputs. Final integrated check happens in S6.

**Touched files:** `packaging/**` only (plus optional short notes in `packaging/AGENTS.md`).

### S5 - UI Playwright happy-path smoke

**Purpose:** pin minimal browser-smoke tooling and add one happy-path spec against the existing dev mock so cutover has a bounded browser signal without adding it to `verify` or CI loops.

**Work:**
- Add exact-pinned `@playwright/test` to `ui/default/package.json` devDependencies, update `package-lock.json` (via npm install), add script (e.g. `smoke:browser`: `playwright test`) that is not part of `verify`. Document Chromium install (`npx playwright install chromium`) in `ui/default/AGENTS.md` or project docs.
- Add `ui/default/playwright.config.ts` at project root: `testDir` outside `src/` (e.g. `tests/`), baseURL, `webServer` using `npm run dev -- --host 127.0.0.1 --port 4173 --strictPort` (mock plugin) or `npm run build && npm run mock:server` on a fixed port; retries 0, single worker, no screenshots/video/trace unless on-first-retry, no visual baselines, deterministic waits (no arbitrary sleeps).
- Add `ui/default/tests/smoke.spec.ts` (or `smoke.browser.ts`): login `admin`/`admin` via `#auth-username`/`#auth-password`; open seeded chat `c1` "The Tavern Meeting"; send via composer `Message text` textarea / `Send`; observe streaming/Stop and click `Stop`; visit a settings tab and perform a save; open a popout `/popout/<surface>?chat=c1` (e.g. `party` or `lorebook`) and assert it loads. One spec only; no per-feature suite.
- Keep root config/tests outside `src/` so Vitest `src/**/*.{test,spec}.ts`, `tsconfig.json`, boundary/dependency/allowlist checks stay unaffected; do not add runtime dependencies.

**Verification:** `npm run verify` passes (typecheck/tests/boundary/allowlist/deps/contract unchanged). Run the browser smoke at most once after implementation per verification policy; if it fails, log the first failing file:line and stop/diagnose via unit/manual inspection rather than retrying. Do not add it to `verify` or CI.

**Touched files:** `ui/default/package.json`, `ui/default/package-lock.json`, `ui/default/playwright.config.ts` (new), `ui/default/tests/**` (new), `ui/default/AGENTS.md` and/or `ui/default/docs/blueprint.md` command note. Do not touch `src/`.

### S6 - W9 cutover finalize (after S1-S5)

**Purpose:** integrate release/packaging, remove the legacy reference, finalize docs/status, and run final verification/smoke; run only after Wave 1 sessions complete (and after any chosen deferred server features if those land before release).

**Work:**
- Integrate S3 + S4: run release build for `linux-amd64` and `windows-amd64`, verify dist trees, `VERSION` vs binary `-version`, packaging overlays, archives, Linux install/systemd dry-run/check, container build if available; fix interface mismatches in the owning files.
- Cutover docs/config: delete local untracked `Legacy/` tree; remove `/Legacy/` from `.gitignore` and `Legacy/` from `.rgignore`; update root `AGENTS.md`, `docs/layout.md`, `docs/plans/recreation.md` status/Phase 4 + next-entry, `readme.md` (replace W0 build/run and "packaging not assembled"/"UI alignment deferred" drift with real package/install commands and current status), `server/docs/defaults-seed.md` oracle wording if it points at removed tree, `PLAN.md` active/deferred, and any live doc links to `Legacy/`.
- Reconcile UI/server doc drift found in discovery: quick-reply bulk delete exists client-side per item; per-rule profile regex add/edit/duplicate/delete/enable exists client-side via whole-set PUT; stale comments in `ImageCard.vue`/`GalleryGrid.vue` if still misleading; blueprint/functional-spec hidden-affordance wording matches reality. Do not claim dropped features unless the decision register is updated.
- CI/release checks in `.github/workflows/ci.yml`: remove stale W0 scaffold-pending skip branches if still present; add a release/build job or check that runs the documented package command for `linux-amd64`, asserts required dist paths + `VERSION` equals `-version`, and preserves existing server/ui verify jobs; avoid adding browser smoke to default required checks unless explicitly approved.
- Final checks: root `scripts/verify.*` (server + UI + docsgen `-check`), release build, minimal loopback binary smoke from a stamped `dist/` tree (`-version == VERSION`, health/capabilities, static UI serving using packaged `defaults/` + `themes/default`), and one Playwright happy-path smoke run (S5) after a build. Update `docs/plans/PLAN.md` + `docs/changelog/` (single orchestrator write), mark/archive `next-wave.md` when done; do not create/push tags without user instruction.

**Verification:** full root verify; release build + bundle validation; loopback packaged binary smoke; one browser smoke; docsgen `-check`; no remaining live references to `Legacy/`.

## Decision register (not Wave 1)

These were listed as deferred UI follow-ups but discovery shows several conflict with current design or lack contracts. Do not implement until the owning design page and route shapes are frozen; each becomes its own server session plus UI wiring/contract regen integration.

| Item | Current reality / blocker | Owner when planned |
|---|---|---|
| **D-110 image row update/delete/move** | Design future hook; no routes or `images.Manager` update/delete/move methods; placement/move must use shared chat+image allocator; group-delete/detach/regenerate-in-place semantics and request/response shapes undefined. UI hides inspector edit/delete/move. | `images` + `chat` allocator + `httpapi`; UI media session after contract regen |
| **Universe entity image action** | Chat/character `image.generate` exists; universe owner half-wired (`generation/actions.go` only character, `images` executor/validate hardcode character, `space/images_hooks.go` only characters). Path convention (`/universes/{id}/actions` vs streaming doc `/universes/{name}/actions`), universe `EntityDetails` mapping, and lock semantics need decision. | `generation` + `images` + `space` + `httpapi`; UI `EntityGallery`/`media` store |
| **Admin backup download / restore-cancel / SQLite summary** | Download explicitly omitted in W6 contract; StageRestore is latest-wins with no cancel method/route (syscontrol restart reason clear needed); SQLite summary fields/source undefined (`backup.Manifest` only path/size/sha; `syscontrol.Status` has no sqlite field). | `backup` + `syscontrol` + `httpapi`; UI Backup/System pages |
| **Account display name/note** | No fields in `accounts`/`auth.Account`/`httpapi.Account`; needs system migration v3, self-service vs admin CAS policy, validation caps, audit, route shape. | `storage` + `auth` + `httpapi`; UI Account/Profile/Users pages |
| **Shared-folder writes** | Current design says read-only exchange (`sharing` has only list/read; no auto-import/export); UI deliberately dropped write affordances. Needs product decision to reverse design or mark dropped. | `sharing` + `catalog` seam + `httpapi`; UI SharedPage |
| **Entity duplicate/reset** | No per-entity duplicate/reset contract or manager methods; reset semantics (blank/default/template shipped defaults) undefined; profile-wide reset is a different owner. UI command slots exist but no routes. | `universe`/`character`/`lorebook`/`promptbook`/`quickreply` + `catalog` + `httpapi`; UI collection editors |
| **Quick-reply import/export** | Bundle JSON kinds are universe/character/promptbook/lorebook; quick replies excluded; generic bundle routes do not accept the kind. Decide add bundle kind or leave per-item REST. Queries/bulk delete: per-item bulk delete exists client-side (S6 doc drift fixed). | `quickreply` + `bundle`/`catalog` + `httpapi`; UI collections |
| **Per-rule profile regex CRUD** | Resolved (S6): UI implements rule-level add/edit/duplicate/delete/enable client-side over whole-set `GET/PUT /profile/regex`; no API-level per-rule CRUD planned. Doc drift fixed in functional-spec/blueprint. | Resolved; `httpapi/prompt_*` only if per-rule API is ever required |
| **Connection duplicate / client-info** | No duplicate route/manager helper; could be client clone over existing create or a server contract decision. `/client-info` absent; `provider/runtime.go endpointFor` never populates `ClientIP/ClientPort`, so accepted `endpoint_mode=client` APIs fail at runtime; needs request-scoped context/snapshot design and route shape. | `provider` + `api` + `space` + `httpapi`; UI Connections/About |
| **Chat-scoped lorebook store** | Resolved: S1 landed chat-scoped store + sync reconciliation + starred/lore/lorebook panels. | Done (S1) |

**Contract-sync rule for future server sessions:** any route/schema addition must regenerate `docs/generated/` + `docs/generated/http-contract.json`, run UI `npm run contracts:gen`, update `ui/default/src/contracts/route-table.json`, and add mock handlers for the complete route set in one integration step; parallel server route sessions must not edit those shared generated/contract files concurrently.

## Living handoff

- Wave 1 landed S1-S5: chat-scoped lorebooks (store/sync/panels + tests; S2 tightened `library.DecodeStrictJSON` trailing-data check), canonical image target locks + shared strict decode/raw-body helpers, root build/dist assembly + `VERSION`/`-version` stamping, packaging assets (Linux installer/systemd, container, archives), pinned Playwright smoke (`tests/smoke.spec.ts`; Stop click via in-page MutationObserver because the mock streams in ~170ms).
- S6 cutover finalize: legacy tree + ignore entries removed; root docs/readme/layout/recreation/defaults-seed and UI drift reconciled (quick-reply bulk delete per item, rule-level regex over whole-set PUT, image/gallery comments); CI scaffold skip removed + `release-linux` build/bundle/archive check added; docsgen regenerated `packages.md`/`tests.md`; final verify + release build + loopback packaged-binary smoke + one Playwright smoke pass.
- Integration fix (S6): Windows-created linux tarballs lacked exec bits (`archive.ps1` rewrote linux tar creation with the .NET tar writer: `chronicles`/`install.sh`/`companion/setup.sh` are 0755, files 0644); `build.sh`/`archive.sh` chmod bundle executables; `build.sh --target linux-amd64` and `archive.sh --target linux-amd64` executed under Git Bash and verified.
- Not executable on the Windows authoring host: `install.sh --check/--dry-run` (linux binary is ELF), Docker build (no daemon), `archive.sh` windows zip (no zip). The CI `release-linux` job runs the linux installer checks; Windows build/archive paths verified locally.
- Next: choose from §Decision register (freeze design pages/routes first) or revisit deferred TTS/release tagging.
