# Settings information architecture and collection-scale editors (D-170) - locked contract

Status: LOCKED (D-170, 2026-12-11). The P4A 19-row tab map in [ui-editor-shell.md](ui-editor-shell.md) 5.1 is canonical; this page records the scope reasoning and the locked target. No implementation is authorized by this page; code, schema, and config changes are owned by the phase plans.

Part of the UI redesign: layout/dirty contract in [ui-layout-save-state.md](ui-layout-save-state.md) (D-166); integration lock in [ui-integration-lock.md](ui-integration-lock.md), roadmap in [ui-refactor-roadmap.md](ui-refactor-roadmap.md), design contract in [ui-design-spec.md](ui-design-spec.md). The historical issue record [ui-refactor-react.md](ui-refactor-react.md) is superseded for decisions. This page owns which setting lives at which scope and how collection editors scale.

## Reporter guidelines (2026-12-09)

- Backup is a global admin concern: it belongs to System, and normal users must never reach it. A profile-level backup can be added later as a separate profile feature, not by moving this one.
- Server-side compression must not be fully profile-owned. A value that cannot exist per user without affecting others must be System. Provider, sidecar endpoint, and model are called out as global; values that cannot affect other users may stay per profile.
  - 2026-12-09 correction: "provider/model" is withdrawn for the provider-connection tier; ownership there does not change (D1). The guideline stands for the compression process: sidecar endpoint/model policy are System.
- Add a profile Defaults page: "Party defaults" as the top section, then "Guided generation", "New chats: cast and promptbook", and the profile defaults that are currently missing because they exist only at chat level.
- Merge History into Appearance with History on top, and rename the merged tab "Chat Config".
- Quick replies and Regex management UIs do not scale: both must handle large collections with a redesigned interaction, not a taller page.
- Chat-level compression may only expose controls that cannot affect other users (for example fallback use or compression level). Model/memory policy is system scope.

## Reporter decisions (2026-12-09, binding for planning)

- **Provider/model/connections ownership does not change.** No system provider editor, no system secrets store, no migration of `api`/`connections`. The earlier "definitely GLOBAL" claim is withdrawn for that tier.
- **Server-side compression must be properly refactored** into what genuinely belongs to System and what may stay at profile (and chat) scope. This is a planning decision only.
- **Chat-level compression** may keep only controls with no cross-user effect; model selection and resident-model policy belong to System.
- **Planning only.** Nothing in D-170 is authorized by this page; no code, schema, or config change is made here. The docs record the target contract; the phase plans implement it.
- This is part of the complete UI redesign, so the target is the new React UI; the contract is recorded now to avoid doing the work twice.

## Locked target (P4A map is canonical)

The only settings id list is the 19-row map in [ui-editor-shell.md](ui-editor-shell.md) 5.1; the group breakdown in "Target IA" below mirrors it and adds no row.

- `compression-server` and `companion` stay gated at cutover.
- Profile `compression` keeps the legacy `server.*` fields **admin-only** until the D-170 server split; non-admins never see them. The split is a post-cutover admin item, not a cutover blocker.
- P4B owns only `connections`, `quick-replies`, `regex`, and `users`; no other row changes.

## Current inventory (verified)

Tab catalog: `components/settings/settings-tabs.ts:67-84`; render switch `settings.ts:228-245`; admin tabs are `system` and `backup` only.

| Surface | Level today | Locator | Contents |
|---|---|---|---|
| Generation -> Connections | profile | `settings-connections.ts:1373-1414` | secrets/APIs/connections panels, cache aside, one editor shell |
| Generation -> Defaults | profile | `settings-defaults.ts:215-240` | five connection-role pickers (chat, party, universe, image, image_text) |
| Generation -> Global Queue | profile | `settings-generation.ts:146-194` | queue sizes and adaptive concurrency |
| Generation -> Images | profile | `settings-images.ts:181-213` | image defaults and `trust_proxy` |
| System | admin | `settings-system.ts:108-141` | auth mode, listen, port, read-only SQLite summary |
| Backup | admin | `settings-backup.ts:215-275` | create, download, stage restore (restart banner), delete |
| Compression | profile | `settings-compression.ts:265-448` | browser worker plus `Server-side compression` fieldset (endpoint, provider, model, quantize, timeout, scan caps) |
| Scroll | profile | `settings-scroll.ts:161-272` | lore ceilings and turn grouping |
| Profile | profile | `settings-profile.ts:525-749` | identity, shipped defaults, cast/promptbook defaults, prompt grouping, party defaults, guided generation, scroll summary, account, reset |
| Appearance | profile | `settings-appearance.ts:160-276` | typography, layout density, palette, custom CSS |
| History | profile | `settings-history.ts:77-98` | main pull, browser pull, default filter |
| Quick replies | profile | `settings-quick-replies.ts:273-373` | flat row list plus one inline form |
| Regex | profile | `settings-regex.ts:86-97`, `regex-rules-editor.ts` | two sections, every rule expanded |
| Shared | mixed | `settings-shared.ts:173-215` | public folder (cross-user) and profile folder, ungated |
| Debug | profile | `settings-debug.ts:236-328` | payload capture, diagnostics |
| About | read-only | `settings-about.ts:131-171` | version, auth mode, listen:port for every user |
| Users | admin overlay | `components/admin/users-panel.ts` | account CRUD |

Drift found while inventorying:

- `About` shows system version/listen/port to every user while `System` is admin-only (`settings-about.ts:134-152`).
- `Shared` exposes a cross-user public folder but has no `admin` flag (`settings-tabs.ts:68-69`).
- Settings tab ids live in five parallel lists (P4A 2.2: `settings-tabs.ts`, `router.ts:29-46`, `state/windowing.ts:43-46`, the `settings.ts` render switch, and `applyInitialTab`); a missing id silently drops a deep link.
- No shared editor shell: every tab hand-rolls header/body/footer with its own `max-width` (640/720/760/820/860/980/1180) and duplicate save bars (`settings-profile.ts:183-194` and `:736-748`).
- Chat settings `History` and `Regex` tabs exist (`chat-settings.ts:21-28`) but `Regex` is missing from `router.ts:49` / `windowing.chatSettingsTab`, so its deep link is dropped.

## Server reality check (verified 2026-12-09)

### Backup: already system/admin

- Routes are admin-only: `GET/POST /system/backups`, pending/stage/restore/delete (`server/src/httpapi/backup_routes.go:10-16`, guard via `globalHandlers.adminOnly`).
- `backup.Manager` is wired as a global dependency (`httpapi/dispatch.go:42`) and owns only `dataDir` (`backup/backup.go:54-63`).
- No backup setting or interval exists in `defaults/`; the WebUI renders admin-only create/restore (`settings-backup.ts:118,216`).
- Conclusion: the guideline is already true server-side. The remaining work is IA: keep Backup under System, never render it for non-admins, and treat a profile backup as a future separate item.

### Server-side compression: genuinely misplaced

- The profile stores a full `server` block under `user.config.compressor` and the editor writes it (`state/config.ts:12-37`, `settings-compression.ts:340-436`).
- Runtime reads it per profile: `compressor.ConfigFromProfile` merges `rate`, `keepTurns`, `minChars` and the nested `server` object (endpoint, provider, model, quantize, timeout, max per scan, force tokens, drop consecutive) (`compressor/config.go:130-186`).
- The companion endpoint is a process-global set once at startup from `app.companion` (`compressor/config.go:24-36`, `main.go:130-131`); the supervisor is one process (`main.go:157-192`); a compressor service is built per profile space (`space/space.go:414-432`).
- Collision is config integrity, not shared mutable state: each request carries its own endpoint/model, so user A does not change user B's output, but any profile can point "server-side" compression at an arbitrary endpoint, bypass the admin-managed sidecar, and use a model the operator never approved. The process-wide resource and its policy are system-owned; exposing them at profile scope is the defect.
- Chat level also overrides compressor fields including `model` and `quantize` (`chat/context_settings.go:33-43`).
- Field-level classification is **not yet locked**: which chat/profile fields execute server-side on the shared companion versus in the browser worker is unverified. The audit must answer that before the split is finalized; do not assume `model` is the only shared-effect field.
- Seeding copies `app.compression` into `user.config.compressor` at profile creation (`docs/subsystems/configuration.md:27`), so legacy profiles already hold the block. A profile `PUT /user` can also write inside allowed domains even for keys the UI never renders (`user/user.go:193`).

Required fix shape (not just a tab move): remove the `server` block from profile config and from the seed; ignore/drop stored legacy values in a migration; reject profile writes to it at the API, not only in the UI; keep the browser worker config (`enabled`, `profile`, `rate`, `keepTurns`, `minChars`, chunk sizes) profile-owned; decide whether the chat-level compressor override keeps `model`/`quantize`.

### Compression field audit (verified 2026-12-09)

Two disjoint consumers exist, and that is the root of the confusion.

| Field | Chat override | Server worker | Companion | Verdict |
|---|---|---|---|---|
| `enabled` | browser start gate (`state/compressor.ts:399,494`) | profile `server.enabled` (`compressor/config.go:153`, `service.go:190`) | - | split: chat = browser-only; profile = server-wide opt-in |
| `rate` | browser (`compressor.ts:400,410`) | profile `rate` (`config.go:139`, `service.go:232`) | per-request clamp 0.1-0.95 (`compressor_server.py:312-315`) | dual, same column, divergent writers |
| `keep_turns` | browser (`compressor.ts:419-424`) | profile (`service.go:207`) | - | dual, divergent |
| `min_chars` | browser (`compressor.ts:422`) | profile (`service.go:223-224`) | - | dual, divergent |
| `chunk_size`, `chunk_overlap` | browser (`compressor.ts:766-767`) | ignored | - | browser-only |
| `model` (top level) | browser ONNX repo id (`compressor.ts:606-653`) | ignored; server uses `server.model` (`config.go:148-150,162`) | per-request arg (`compressor_server.py:316`) | browser-only at chat/profile top level |
| `quantize` (top level) | browser dtype (`workers/compressor.ts:71-74`) | ignored; server uses `server.quantize` | per-request `int8/fp16/auto` | browser-only at chat/profile top level |
| `server.model`, `server.quantize`, `server.endpoint`, `server.provider` | ignored | profile-wide (`config.go:152-179`) | one shared process | **system in effect** |

Critical findings:

- The chat `compressor.settings` block has **zero Go consumers**; it is written, validated, and returned to the client, but only the browser reads it (`chat/context_settings.go:31` calls it a browser override; `chatsettings/chatsettings.go:39-41`). Chat compression cannot affect another user today.
- Because the chat block is browser-only, a chat `enabled=false` does **not** stop the server worker, and chat `keep_turns`/`min_chars` cannot raise the server's profile values. The same chat can be compressed by two engines with contradictory rules (`service.go:207,223`).
- The server worker resolves config once per chat dequeue from the **profile** closure (`service.go:189`); the chat id never participates. Per-chat server compression does not exist.
- `SetCompanionEndpoint` is process-global (`config.go:27-36`, set at `main.go:130-131`); a profile `server.endpoint` is the only bypass and skips the supervisor and shutdown token.
- Companion model lifecycle today: lazy load, one `PromptCompressor` per `model|quantize` pair, **kept forever**, no unload, TTL, memory cap, or resident limit (`compressor_server.py:148-170`); inference serialized by one lock (`:135-143`); supervisor passes no `--preload`/`--device` (`companion/supervisor.go:345-350`).
- Browser `model` accepts any string up to 200 runes (`chat/context_settings.go:67-69`) and downloads it from Hugging Face, while the UI list is a fixed catalog (`state/compressor.ts:94-115`); the chat patch is an unvalidated download path.
- Compression fields are absent from the Scroll cache key (`scroll/engine.go:94-104,318-319`), so a model change never invalidates cached response ids; new compressed text applies on future scans. Whether a compressed-text write marks the engine dirty is unverified.

### Provider, model, connections: profile-owned by design (ownership unchanged)

- `api` and `connections` rows live in `profile.db` (`storage/schema.go:23-49`); secrets use a per-profile key file (`docs/subsystems/providers.md:29,59`).
- Model is a connection field; provider is an upstream selector on aggregate-router connections (`providers.md:18-20,32`; `api/types.go:53-60,121-180`).
- Two users hold separate databases, so these values do not interfere today. Promoting them to system would create sharing and contention, not remove it; it also breaks per-profile secret keys and per-user provider accounts.
- Decision recorded in D1: ownership stays. No migration.

## Guidelines to implement (proposed contract)

- **G1 Scope rule.** A value that configures a process-wide resource (listener, auth, sidecar process/endpoint, server-side compression policy, backup, model catalog) is System. A value that changes only the requesting user's prompts, history, or presentation is Profile. A value that changes one chat is Local, and every routinely re-set local value gets a Profile default.
- **G2 Non-interference test.** If two profiles changed the value at the same time, would either user's output or the process change for the other? Yes -> System. No -> Profile.
- **G3 Enforcement in depth.** System-only means: no profile field renders for non-admins, no profile write path accepts the key, and the shipped seed does not copy it into profiles. Hiding a tab is cosmetic and not sufficient.
- **G4 Backup is System-only.** Never rendered for non-admins; a future profile export/backup is a separate feature with its own scope.
- **G5 One Defaults page** for profile defaults, "Party defaults" first, then guided generation, then new-chat cast/promptbook, then the remaining defaults; connection facets stay in Generation.
- **G6 Chat Config** = History on top, Appearance below, one tab; one save model (see D4).
- **G7 Collection editors** use one master-detail contract for every unbounded collection (quick replies, regex first; lorebook/promptbook entries should follow). No always-expanded per-entry forms, no page-length row lists.

## Decisions (locked; D-170)

All items below are locked by the P4A map; recommendations are recorded as accepted. Historical rationale is preserved.

### D1 Provider/model scope (decided: unchanged)

- Reporter decision 2026-12-09: ownership does **not** change. Connections, models, providers, and secrets stay profile-owned (`profile.db`, per-profile `secret.key`). No system provider editor, no shared credential store.
- Recorded rationale: profile databases are already isolated, so two users do not interfere; promoting these rows would create sharing and break per-profile secrets. Only process-wide values move.
- Rejected options: (B) move connections to System; (C) hybrid shared plus personal. Neither is authorized.
- Non-goal: any migration of `api`/`connections` rows or secret storage.

### D2 Compression scope (decided from the 2026-12-09 audit)

**System (admin):**

- Companion endpoint: the only endpoint. Delete the profile `server.endpoint` escape hatch; it bypasses the supervisor and the shutdown token (`compressor_server.py:336-344`).
- `server.provider`, `server.model`, `server.quantize`, timeout, max per scan, force tokens, drop consecutive.
- **Resident-model policy** (new): allowed model set plus maximum resident models. Dependency: the companion currently keeps one `PromptCompressor` per `model|quantize` pair forever, with no unload, TTL, or cap (`compressor_server.py:148-170`), and serializes all inference under one lock (`:135-143`). The policy cannot ship before the companion gains eviction plus preload/device control; plan the setting, do not promise concurrency the sidecar lacks.
- Browser model allowlist: constrain the HF/ONNX repo id to a system-curated set. Today any string up to 200 runes is accepted and downloaded (`chat/context_settings.go:67-69`; catalog at `state/compressor.ts:94-115`). This is a supply-chain control, enforced server-side.

**Profile:**

- Browser worker only: `rate`, `keepTurns`, `minChars`, `chunkSize`, `chunkOverlap`, browser `model`/`quantize` within the system allowlist, browser `enabled`.
- Server compression opt-in/out (`server.enabled`): allowed because it only turns work on or off for that user's chats; it changes no shared policy and no other user's output. Note CPU contention: inference is serialized across all profiles, so a heavy user can slow others; that is usage, not configuration.
- Remove `server.endpoint`, `server.model`, `server.quantize`, `server.provider`, `server.timeout`, and scan caps from profile config.

**Chat:**

- Chat compression is browser-only today: `compressor.settings` has no Go consumer, so it cannot affect another user. Allowed fields: browser enable, rate/level, fallback ladder, chunk sizes, browser model/quantize within the allowlist.
- Do not add a server consumer in this item. Server-side per-chat compression would need chat-aware config resolution in `compressor.Service` (today it resolves the profile closure once per dequeue, `service.go:189`) plus a model-lifecycle policy.
- Fix the misleading split semantics: a chat `enabled=false` does not stop the server worker, and chat `keep_turns`/`min_chars` cannot raise server values (`service.go:207,223`). Either label the chat panel as browser-only or hide it when server compression is active. Recommendation: label plus a clear statement of which engine owns which row.

**Migration and enforcement:**

- **Cutover sequencing (locked):** the profile Compression page keeps the legacy `server.*` fields **admin-only** until the server split lands; non-admins never see them. `compression-server` and `companion` stay gated at cutover. The split is post-cutover and not a cutover blocker.
- Stop seeding `compressor.server` into new profiles, drop or ignore legacy keys, reject profile writes at the API, and update `configuration-owners.md` so no key has two owners.
- Compression is not part of the Scroll cache key (`scroll/engine.go:94-104,318-319`); a model change affects future scans only. Whether a compressed-text write forces a rebuild is unverified; do not promise immediate recompression.
- No implementation in this item; the split is the target contract for a later post-cutover phase.

### D3 Defaults page name and ownership

**Locked by the P4A map:** the new page id is `defaults` (Group Profile), and the old Generation pane is `connection-roles`. The name clash is resolved by the id rename, not by renaming the new page.

- New top-level profile tab `Defaults`; the old `Generation -> Defaults` pane is `connection-roles` (A-10). Move into it: Party defaults (top), Guided generation, New chats cast/promptbook, Prompt grouping. Keep account/reset in Profile.
- Missing defaults to add, from chat-only inventory:
  - **Default lorebook attachments** (user books): genuine gap; no profile default today (`chat-lorebook.ts:569,576`).
  - **Default promptbook attachments**: exists (`settings-profile.ts:592-646`); do not duplicate.
  - **Instruction/post-instruction toggles**: entity-owned defaults from the universe card (`default_toggle`/`required`; `docs/subsystems/libraries.md:47`); not a profile default.
  - **Regex enabled state**: per-rule `enabled` already exists; the chat `regex_disabled` list is a chat exception list. A profile "disabled by default" set would duplicate the rule flag; recommend no new default.
  - **Chat action toggles** (`actions`): declared in `ChatInfo` but no editor found; separate lead, not a defaults field.
  - **Promptbook per-chat mute** and **lorebook activation**: mute is per chat by nature; activation default is the gap above.
  - **History/Images/compression/party/context** already have profile counterparts; do not duplicate.

### D4 Chat Config merge

- History uses an explicit save bar (`renderOverridePanel`, `settings-history.ts:79-97`); Appearance autosaves with a debounce (`settings-appearance.ts:112-127`). Merging tabs forces one save model. Recommendation: explicit save for the whole tab (matches D-166 dirty-state rule), converted from Appearance's autosave.
- "History on top" = Main chat pull first, then History browser pull, then Appearance sections.

### D5 Collection editor contract

**Locked by P4A `CollectionWorkspace` and P4B 6.1;** the contract below is the accepted input, not a new decision.

Adopt the Connections pattern (already planned in `docs/plans/connections.md:107-148`) as the shared contract:

- list pane: virtualized rows, fixed row height, search, filter chips, count, typed selection key, multi-select;
- detail pane: one editor, fixed header/footer, body-only scroll, reset scroll on selection change;
- bulk actions: enable/disable, delete, reorder; no per-row action duplication;
- empty state outside the list; no page-length growth.

Apply to:

- **Quick replies**: virtualized rows (shortcut, name, category, preview), category filter, search; detail editor for name/shortcut/category/text; bulk delete/export; drag or move-to reorder. Replace the flat `list` grid and inline form (`settings-quick-replies.ts:273-373`).
- **Regex**: section tabs with counts (`from_provider`, `to_provider`), virtualized collapsed rule rows (name, enabled, note/badges, set-field count), one expanded editor at a time; search, filter by enabled, bulk enable/disable/delete, import/export; keep the universe-editor reuse working. Replace the always-expanded articles (`regex-rules-editor.ts:515-668`).
- Prefer reusing `ui-virtual-list` and `ui-pick-panel` (`components/ui/ui-virtual-list.ts`, `ui-pick-panel.ts`); no new list primitive if these cover it.

### D6 Scope of the System tab

**Locked:** the Admin group rows are exactly the P4A map's `system`, `compression-server` (gated), `companion` (gated), `backup`, and `users`; model catalog and companion health are sections inside those pages, not separate rows.

System should become the single admin home: listener/auth (existing), Backup (existing), Server-side compression (D2), companion/sidecar health and controls (D-163/D-168), model catalog URL/TTL if exposed. Move, do not duplicate. Strip system info from `About` for non-admins.

## Target IA (locked; P4A map is canonical)

The 19-row map in [ui-editor-shell.md](ui-editor-shell.md) 5.1 is the only settings id list (the groups below mirror it). No second list of tab ids exists in the React app; router validation, nav, Spotlight, and `?tab=` all read it.

- **Profile**: `chat-config` (History -> Appearance), `defaults` (Party defaults first, Guided generation, New chats cast/promptbook, Prompt grouping, Default lorebook attachments gated), `compression` (browser; legacy `server.*` admin-only), `scroll`.
- **Generation**: `connections`, `connection-roles`, `queue`, `images`.
- **Data**: `quick-replies`, `regex`, `shared` (public folder admin-gated at section level).
- **Account**: `profile`, `about`, `debug`.
- **Admin**: `system`, `compression-server` (gated), `companion` (gated), `backup`, `users`.
- **Chat**: unchanged level; History/Regex stay chat overrides; the dropped Regex deep link is fixed by P5's chat tab set.
- `compression-server` and `companion` stay gated; the D-170 server split is post-cutover, not a cutover blocker.

## Resolved questions (historical)

All items below are closed by the locked P4A map or deferred to named post-cutover work; no open design question remains for this item.

- Chat compression panel: label it browser-only, or hide it while server compression is active? **Resolved:** label plus an explicit engine-ownership note; no server consumer (P4A `compression` page).
- Companion eviction design: which eviction policy (LRU, max resident, preload set) and whether CUDA `--device`/`--preload` belong in `app.companion` or a new compression block. **Deferred:** D-163 / `compression-server` post-cutover work.
- Compressed-text invalidation: does a `SetCompressedText`/browser `PUT .../compressed` write mark the Scroll engine dirty, or only apply on the next cadence rebuild? Affects any "takes effect now" claim. **Deferred:** post-cutover verification.
- Does single-user mode change the answer? In single mode there is one admin and one profile, so "global" and "profile" are the same operator; the storage scope still differs. **Resolved:** no contract change.
- Which profile defaults are genuinely missing beyond lorebook attachments? Needs a chat-settings walkthrough by the reporter. **Resolved:** P4A `defaults` page list; the rest are explicitly rejected (D3).
- Should `Shared` be admin-gated? The public folder is cross-user but ungated today. **Resolved:** section-level admin gate on `shared` (P4A 5.4).
- Backup retention/interval: none exists; does the reporter want a scheduling setting, or only the existing manual create/restore? **Resolved:** manual create/restore only; no scheduler.

## Out of scope / non-goals

- No profile-level backup in this item; no backup scheduler unless requested.
- No ownership change for provider connections, models, or secrets (decided).
- No per-chat server compression and no new server consumer for `compressor.settings` (decided).
- No implementation until a phase is authorized; this page is the target contract only.
- No new list primitive; reuse `ui-virtual-list`/`ui-pick-panel`.
- No change to provider/connection runtime resolution.

## Acceptance (locked)

- Normal users cannot see or write System or Backup, and the API rejects profile writes to system-only keys (compression server block included).
- System owns the companion endpoint, provider/model/quantize, scan caps, and the allowed/resident model policy, with companion health adjacent.
- Profile keeps browser compression plus a server on/off toggle; chat keeps only browser-only controls and states which engine owns each row.
- Browser compression model ids are restricted to a server-enforced allowlist, not an arbitrary repo id.
- A profile Defaults page exists with Party defaults first and every chat-level value that warrants a default covered or explicitly rejected.
- History and Appearance render as one Chat Config tab, History first, with one save model.
- Quick replies and Regex use the master-detail list contract and remain usable at 500+ entries with no page-length growth.
- Generated docs and the owner matrix (`configuration-owners.md`) updated in the same change; no key with two owners.

## Next (historical exploration brief)

- Companion work required by the resident-model policy: eviction/unload, max-resident cap, `--preload`/`--device` plumbing, and a memory figure per model; none exists today (`compressor_server.py:148-170`, `companion/supervisor.go:345-350`).
- System config store: `system_config` key/value vs `defaults/configs` for compression server fields and model policy; restart/apply semantics; migration of `user.config.compressor.server` and seed removal; `user.ConfigDomains` tightening; server-enforced browser model allowlist.
- WebUI tab restructure cost: three parallel tab lists, deep-link filtering, admin gating; extract the shared settings shell and one save model.
- Collection rework cost: virtual-list row contracts, regex section model, quick-reply reorder endpoint (`POST /quickreplies/reorder`) and bulk operations; no bulk endpoint exists for regex.
- Reporter walkthrough of chat settings to finalize the defaults list.
