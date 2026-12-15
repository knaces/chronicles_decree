# UI functional specification (Pass 1)

**Purpose.** Defines what the UI does: screens, workflows, actions, states, data needs, and invariants. Library-agnostic. Implementation rules live in [blueprint.md](blueprint.md). Server behavior lives in [server/docs](../../../server/docs/index.md). Routes are relative to this project's serving base (`/` for the default project, `/<theme>/` when served under a prefix); API calls target the server origin root.

## 1. Mental model and global shell

- One app with three primary destinations: **Landing** (no chat open: chat list/explorer + new chat), **Workspace** (chat open: stream + composer + rails), and **Library/Settings** pages. Auth screens (login, first-account setup, invitation accept) sit before the shell.
- Shell: header (brand/global menu, active chat name/menu), workspace body (left rail, center stream/composer, right rail), or page body for library/settings. Global menu: New chat, Chats, Universes, Characters, Lorebooks, Promptbook, Settings, Shortcuts, Log out.
- **Surfaces and windows (multi-monitor):** every surface has one definition and can run where it fits: docked **rail/panel** (party, lore, queue, notifications, media strip/panel), **overlay/dialog** (lightbox, inspector, confirm, search browser, guided dialog, payload preview), **page** (landing, library, settings), or its own **browser window** (`/popout/<surface>` or any page opened in a new window). Real OS windows provide multi-monitor use: open as many as needed (multiple chats on separate monitors, controls/lorebook on another, media on a third). Windows are peers (no master), pin their context, and share state through the sync layer and UI-state store. No in-page floating window manager, drag/resize, or z-order.
- **Flexible but reasonable:** simple defaults and common controls come first; secondary panels/advanced fields stay hidden until requested. Nothing is configuration-away: every setting, advanced/raw editor, host choice, and hidden panel stays reachable from its menu, the command palette, or settings. Only permission gates (admin) hide surfaces.
- Surface host choice, open window set, and per-surface view state persist in UI state; opening a surface in another window or restoring windows is always a user action (browser popup rules).
- Responsive: below 900px rails become overlay drawers (one open at a time); collection list/detail switches at 760px; composer compacts; content adapts by container width, not a separate mobile build.
- Theme: single preset (Aura) with light/dark (`app-dark`); no custom CSS or theme designer. No brand-new visual-system features beyond the preset.

## 2. Landing / explorer

- Last-chat card: Resume; Restart chat clears it. Chat list: filter/search, rows (#id, name/universe/scenario, last activity, turn count, branch badge), resume, delete with confirm naming the chat id.
- New chat panel: universe picker, scenario picker (including "No scenario"), optional name, connection picker (preselected from connection roles; warning + link when no chat connection exists), promptbook extras with default chips; create chat with busy state and inline errors.
- Empty states: no chats, no universes, no matches. Open failure keeps the explorer and clears selection.

## 3. Chat workspace

### 3.1 Reading history

- Rows are the only message source, grouped into turns by boundary (user row or greeting). Greeting = turn 0; rows after a boundary belong to its tail; an orphan tail renders as "Ungrouped".
- Message card: speaker/avatar, role/author badges (Universe, Party, Follow-up, Greeting), id/time (hidden for provisional rows), markdown body, collapsible reasoning, media block, badges (Edited, Compressed, Stale, Live; max 3 in header, rest in details), actions.
- History window: newest page loaded; older content pages in on scroll; one scroll owner; pinned-to-bottom auto-scroll only while pinned; jump-to-latest pill when unpinned and new content arrives; scroll-to-turn from search/links pages in the target and centers it; missing target shows a notice.
- History browser: search-first (chat or profile scope), filters (role/origin/member/date), paged browsing when query is empty, hit excerpts jump to turn. Compact in-chat search strip (e.g. `/search`) searches the current chat only.
- Stale marker when the prompt state changed; out-of-sync banner + Refresh when resync was needed.

### 3.2 Turn actions

- Copy; inline edit (Save/Cancel; in-place, marks downstream stale); branch from turn; delete row or turn with confirm naming counts; selection mode deletes a contiguous range (with images) with confirm and result toast.
- Variants: prev/next `n/m` selecting existing candidates (non-destructive, never cascades); regenerate actions: R2 regenerate primary (variants), R3 regenerate party block, R4 regenerate whole turn, R5 Generate reply on an empty tail, R6 delete response. Destructive regenerate confirms with counts computed from the live projection and recomputed at confirm time; mismatch aborts. Greeting variants use scenario greeting swipe (not regenerate).
- Continue is offered on an eligible tail (never user-ended/empty); Move (reposition) is offered where the server allows it. No job-level retry: failures are repaired by a new turn action.
- Actions on sealed rows vs current/live tail differ only by what the server permits; disabled/hidden affordances never send rejected requests.

### 3.3 Live turn, streaming, errors, drafts

- Current turn shows a pending stage placeholder; streaming text with caret; grouped party output parsed into per-member live rows; reasoning disclosure. On commit the canonical row replaces provisional text; rows dedupe by id; `snapshot` replaces job-local state.
- No optimistic canonical row. A provisional boundary (from the send attempt) is a projection artifact without an id; the user row appears canonically on `commit`.
- Error notice on the turn (not persisted): human message, recovery actions, copyable request id; 409 busy shows "generation in progress" and refetches; cancel is neutral and marks no row. Stream retraction re-parses without flicker.
- Drafts: per-chat local draft restored across reload/switch/popout; cleared on 2xx accept only if unchanged; pre-seal failure/cancel restores the attempt text (Insert/Replace chip if the user typed meanwhile); never blocks offline; per-chat isolation.
- Stop: cancels text jobs only (reply/regenerate/continue/party), commits received text as written (no marker); images untouched.

### 3.4 Starred lorebook notes (author-note equivalent)

- Chat-scoped starred lorebook entries shown as quick notes: add/edit/remove/reorder/toggle a simplified note view over an ordinary lorebook entry (transient, ignore-budget, always-on by default); underlying lorebook fields stay reachable (not a second data store).
- Notes attach to the chat and inject via the normal transient lore path (tag dedupe, MCW bound, per-pull evaluation); changes invalidate the prompt like any lore edit.
- Accessible from the composer Starred control and a popout surface; entries can be created from the chat or attached from existing chat/universe/user/character lorebooks.

### 3.5 Card extension data (extension store)

- The universe card may declare extensions (ext_uid, namespace schemas/fields, command targets, simple display metadata); each chat keeps validated records keyed by `(ext_uid, namespace, entry)` with timestamps/revisions. Mutations happen through commands (composer or regex/action-captured, e.g. `/store <ext> <namespace> <entry> set|get`), never direct chat messages; the store is a low-criticality sandbox that cannot touch core data.
- A chat-scoped viewer surface (panel/window, reactive from shared DB) renders a basic table/field view from the definition; richer views use trusted UI-registered renderers; missing definitions fall back to a basic/raw view and are not injected into prompts.
- Current tracked state appears in prompts only as a volatile tail contributor (never history or cached prefix); values update each pull from the store.

## 4. Composer and sending

- Anatomy: autosize text box; Send/Stop button; connection selector (name/model/context; disabled while a text job is active on the chat; missing/invalid connection blocks send with an inline warning + link); mode indicator (chat or image); quick-reply/quick-action entry; Starred; overflow menu (manage quick replies, confirm-stop setting, commands help, select posts).
- Token meter: count-only (`~N`), debounced, cached, abortable; failure shows `-`; no fabricated budget denominator.
- Slash menu combines commands and quick replies, inserts at caret, keyboard navigable, IME-safe. Commands are **fire-and-forget**: one parse, one immediate result (toast/row update/job/insertion), no assistant tool protocol. Commands: `/image` or `/img` (image job: scene/focus/raw/edit modes), `/party` (out-of-turn party generate = server R3), `/db` (server metadata command on committed rows; shows result toast), `/search` (chat search), `/roll` (client-side resolved before send); `/lastreply` is server/rule-only. Quick reply chips insert or send per user preference; snippets can have categories and ordering.
- Send states: idle/empty (Send disabled); idle/text (Send); running/empty (Stop; Enter inserts newline); running/text (Stop & Send with confirm setting default "confirm": enqueues a cancel action then a send action in order; the server starts the send after the previous generation settles; UI shows stopping/queued until then and keeps the draft); queued (Send disabled + Stop); offline (Send disabled with reason, draft intact; Stop allowed to enqueue a cancel). Stop & Send is not blocked on images.
- Send flow: enqueue the chat action with an idempotency key through the sync layer/outbox (server action queue serializes per owner; same shape as the outbox message); retries reuse the key; 4xx is definitive (inline error, draft kept, focus textarea); pre-seal failure restores draft; sealed attempt stays as a turn and is repaired by actions. No client-side queue of multiple prompts beyond the queued cancel+send sequence.
- Cancel/Stop is itself a queued `cancel` action (no separate endpoint); a local stream abort only detaches and resumable streams continue; the UI never depends on aborting the HTTP request to stop work.
- Optional payload preview before send (debug preference).

## 5. Jobs, notifications, health/offline

- Job record shows kind, title/target, phase, queue position when queued, elapsed, attempts when >1, retry countdown when throttled; no fabricated percentages.
- Surfaces: **Notifications** panel (right rail/popout; Active/Completed groups, filter All/Chat/Images, clear completed, cap 50) and **Queue** panel (queued/paused only, compact, cancel; empty message); job dock (collapsed pill with count/worst status; up to 3 cards + overflow; Ctrl/Cmd+J; survives rail collapse); toasts only for terminal outcomes (done 5s, error persistent, suppressed while its card is visible in an expanded dock, one per job, cancelled only when dock collapsed).
- Card actions: Stop (live), Open (chat/turn/media), Regenerate (terminal image only), Dismiss (terminal only), copy id.
- Offline/reconnect: one health model from the sync layer; online/offline and per-chat sync health; after a threshold (e.g. 30s) Send disables with reason while draft/cards/scroll persist; resync by state snapshot; resume streams by cursor; `job_lost` triggers resync. A chat's outage never disables another chat.

## 6. Media

- In-chat images: collapsed strip/expanded card, status placeholders (queued/generating), error with reason + regenerate/delete, variant group arrows, inspector dialog (metadata, editable generation fields feeding regenerate, delete confirm).
- Media rail/panel: turn-grouped sections with count and "Open turn"; tiles keep aspect ratio; infinite paging; collapsed groups are session-only; click ready tile opens fullscreen lightbox (zoom/pan, variant arrows, Esc closes topmost layer).
- Missing/404: placeholder with retry/remove. Failed: error box, never broken-image icon.
- Entity galleries (characters, universes): upload (PNG/JPEG/WebP/GIF), tags, note, delete, primary selection, generate (Imagine) via job; avatar falls back to initials.
- Entry points: composer `/img`, inspector regenerate, chat settings Images tab, entity gallery Generate, failed image job Regenerate. Images anchor to turns by id and interleave by position; they never enter the chat log/prompt.

## 7. Settings IA

- Grouped navigation: **Profile** (Chat & Appearance, Defaults, Compression, Scroll), **Generation** (Connections, Connection roles, Queue, Images), **Data** (Quick replies, Regex, Shared), **Account** (Profile, About, Debug), **Admin** (System, Compression server, Companion, Backup, Users). Admin pages hidden for non-admins; API is authoritative; unknown/unauthorized tabs route to the first visible page.
- Scope: system/admin settings, profile settings, chat-local settings (chat-settings editor only), browser-only settings (compression worker; UI prefs live in UI state). Inheritance shows "inherit -- resolved"; seed-backed fields show default/edited badges + per-field reset; chat overrides show clear-to-inherit. Progressive disclosure: common fields first, an "Advanced" section exposes custom values, raw/advanced editors where the entity supports them, and overrides; no server capability lacks a UI path.
- Chat-settings editor (chat-scoped only, no standalone page): tabs General, Party, Images, History, Regex, Compression; one draft + one Save across channels; popout allowed when clean, blocked when dirty.
- Connections: composite navigator (Secrets, APIs, Connections; cache grouping by session); secret values write-only/never shown; API endpoints (api/fixed/client; no bridge); connection fields, model catalog + free text, upstream provider (aggregator protocols), effective concurrency = min(API, connection), chat/image options, scroll/party fields, test connection inline, default-role stars, duplicate/delete; planned export/import with secret references only.
- Images defaults: style/focus/textgen pre-post/dimensions/steps/cfg/prompt template/negative/trust proxy, seed badges + reset. Scroll: lore budget/grouping/party grouping. Queue: caps/adaptive throttling. Connection roles: five pickers filtered by capability. Defaults: party defaults, guided guide overrides, new-chat cast + promptbook lists, prompt grouping delimiters, default lorebook attachments (gated). Compression: browser worker fields; server policy page is admin-only.
- Account: identity name/note; password set/change/remove; sessions list/revoke/revoke others/sign out; reset profile with "also clear API connections and secrets" checkbox and confirm naming deleted content.
- Admin: users (list/search/filter, create with password or invite URL shown once, reset password, reissue invite, delete with confirm, role); system (auth mode, listen/port with save + "restart to apply", read-only SQLite summary); backup (list, create, details, download, delete, stage restore + pending banner); shared folders (public/profile file list, upload, download, delete, import); debug toggles. Planned: admin controls (restart, re-listen, kick all, companion controls) and session/device/audit surfaces.

## 8. Collections and editors

- Template: list + detail (optional section rail if multi-section); search (debounced), filter chips, sort, count, add; fixed-height rows with title, one meta line, <=2 badges, menu; virtualization above ~50 rows; selection keys survive filters (hidden-selected note); create mode as pinned "New" row; empty/loading/error/filter-empty states keep context. Complexity is staged: primary fields first, advanced fields in an "Advanced" section, and a JSON/advanced mode where the entity already supports structured input (no permanently hidden field).
- Editor: header title/badges, body, footer action region: save status (saved/dirty/saving/saved 2s/error with retry + copyable id), secondary commands (Test/Duplicate/Export/Reset), destructive Delete; Cancel when dirty + Save (disabled clean); Ctrl/Cmd+S; validation summary + focus first invalid; conflict banner "Changed elsewhere" with Reload/Overwrite; never toast-only failure.
- Draft model: one draft per edited entity/channel; dirty = diff from baseline; baseline/token adopts the server echo on save; edits during save keep dirty; save blocked while in flight; every close/switch path uses one Save/Discard/Stay guard (multi-dirty sheet: Save all/Discard all/Stay); unload guard only for dirty editor drafts, never composer drafts; clean surfaces adopt external changes, dirty ones hold; secrets/users use last-write-wins.
- Commands/bulk: duplicate/export/test/delete/reorder/star/reset/attach/detach run as explicit commands (disabled in flight; duplicate/export require a clean persisted entity; delete confirms name + blast radius; 404 = success). Bulk opt-in per collection: serial, cap 100, progress, partial failures kept selected with retry copy, disabled while a selected row has a dirty draft (quick replies delete; lorebook entry enable/disable; regex enable/disable/delete).
- Collections: universes (General/Lorebook/Images/Cast/Regex; instruction sets, scenarios, greetings, cast, gallery, JSON/form segmented editor, duplicate/export/bundle/delete, guided launches); characters (sections General/Content/Extra Lore/Advanced; persona, party text, entries, gallery, JSON config); lorebook (3 panes: books/entries/editor; homes; triggers/placement/budgets; chat books copy/export planned; attach/detach via chat refs; export/import; bulk enable); promptbook (placement/scope, refs badges, reset to shipped, export/import JSON); quick replies (shortcut normalization + reserved rejection, category, reorder, bulk delete, export); regex (two sections, rule fields, targets must be one side, per-rule save into profile rule set, import/export, enable/disable/delete); connections; image defaults; guided overrides; scroll; queue; roles; defaults; shared.
- Import/export/share flows: JSON bundle export/import with mode skip/overwrite/copy and server per-item decisions + result tally; tar.zst bundle for universe/character; shared folders; defaults catalog import (Starter/Reload presets, skip marker, overwrite flag); seed update prompt (review current vs shipped, update or skip); SillyTavern import (planned, review step).

## 9. Guided generation

- Transient dialog/split view (not a route or popout): inputs pane (connection picker, brief, host draft context, scenario count/toggles, advanced per-run template/schema overrides) and requests pane (one card per request: status queued/running/done/error, attempt, preview, Accept/Dismiss/Retry with frozen request body).
- Kinds: universe (shell -> scenarios -> greetings), scenario (scenario -> greetings), greeting (greeting), character (single character sheet); future lorebook/chained scopes fit the same steps.
- Preview/fit debounced with a no-provider preview call showing payload tokens/context/output cap; Generate disabled with explicit reason (no connection, empty brief, fit failure, missing scenario); over-context blocks.
- Requests are session-local (reload clears; closing the dialog keeps them until Finish/Cancel; Cancel confirms when requests exist). Finish merges accepted results into the host draft and never writes the server; the host editor's Save is the only write. Accepted markers clear on host save/discard.
- Errors are inline with retry: validation, fit, provider, and malformed-output (`guided_invalid` with raw tail; D-144 diagnostics planned: truncation cause, finish reason, copy).

## 10. Multi-window use, keyboard, accessibility

- **Window/surface model:** surfaces come from one registry (id, title, context requirements, allowed hosts, default host, singleton or context-keyed instance). A surface can open in a real browser window via `/popout/<surface>?chat=&tab=&turn=` with minimal chrome; whole pages (`/chat/:id`, `/library/:kind`, `/settings/:tab`, landing) also open directly in more browser windows for multi-monitor workspaces. Windows are passive routes, peers (write outbox through the same sync layer), and pin their context (never retarget). This is the multi-monitor mechanism: OS window management places windows across monitors; nothing is emulated inside the page.
- **Instances:** one instance per `(surface, context)` by default; re-opening focuses the existing window when the browser allows, else reuses the instance state key without duplicating data. Popping a docked panel out leaves a placeholder slot (title, "Popped out", Focus, Dock). Open windows/slots and per-surface view state persist in UI state; restoring windows happens on explicit user action (browser popup rules); reloading a window restores its own surface from its route.
- **Cross-window intent:** actions that target another window carry intent in the route (`?turn=`, `?tab=`) and open/focus that window; there is no master window. Surfaces that can pop out: history/search, party, media, notifications/queue, chat settings, context, turn detail, starred, lorebook, extension data viewer, debug, settings tab, plus chat/library/settings pages. Guided is a transient dialog, never a popout. No in-page floating window geometry/z-order.
- Keyboard: global spotlight (Ctrl/Cmd+K), settings (Ctrl/Cmd+,), toggle left/right rails (Ctrl/Cmd+B / Ctrl/Cmd+Shift+B), dock (Ctrl/Cmd+J), help (`?`), Esc closes topmost layer; chat Alt+Up/Down prev/next turn, Alt+End latest, Alt+Left/Right variants; composer Enter send / Shift+Enter newline / Ctrl+Enter force / `/` menu / Esc close; editor Ctrl/Cmd+S, Esc guarded; IME guard; single-flight dispatch; help generated from the shortcut registry.
- Accessibility: landmarks + skip links; focus management/traps for dialogs; roving tabindex for tabs/menus; live-region announcements for generation start/commit/stop/fail/saved/search count/media ready (deduped, never per-token); live tail `aria-busy`; virtualized rows expose setsize/posinset; icon buttons labeled; state never color-only; reduced-motion respected; 44px targets; 200% zoom/320px reflow keeps primary actions.
- Errors/loading: inline errors before toasts; human message + recovery + copyable request id; skeletons match final layout; stale-while-revalidate keeps last content; buttons keep width while busy; double submit blocked; drafts never replaced.

## 11. Data needs and invariants

- Chat: `ChatSummary`, `ChatInfo` (universe/scenario/greeting/settings/party/lorebook refs/connection), `Row` (id, position, parent, role, author/member, text, origin, meta, turn ordinal), `Image` (position, anchor, variant group, status, prompt fields, dimensions), `Job` (kind, state, phase, retry, target, error), live tail (stages/provisional), history page, search hits, context preview, party roster, starred lorebook quick-note entries, card extension definitions/records.
- Collections: `UniverseCard` (+ summary/source/tags/cast/gallery), `Character`, `LorebookBook` + entries, `PromptbookEntry`, `QuickReply`, `RegexRule`, `Secret` (metadata only), `API`, `Connection`, profile config/seeds/effective, guided scope catalog, `Backup`, `SharedFile`, `User`, default catalog.
- Invariants: rows only source of truth; boundary never in tail; greeting never regenerable; provisional rows never canonical; one active generation action per owner (queued action messages in order; cancel is an action type; UI outbox mirrors the queue with unique message key + group lock); `commit` replaces provisional and dedupes by id; no duplicate messages after resync; pending derived from jobs, never stored; drafts local-only; one editor draft per surface; conflicts explicit; secrets never displayed; guided never writes server; UI state rows revisioned and never created by reads; admin gates cosmetic; shared DB rows are the cross-window state/queue source (liveQuery) holding materialized documents (rows, live turn document, jobs, records); a view can always rebuild from REST/state snapshots; stream deltas/events mutate those documents once and are never replayed by views (commit replaces the live document with canonical rows); a stale window baseline triggers a full refresh; extension records are never chat rows and update only via revisioned commands, appearing in prompts only as current-state volatile tail data.

## 12. Open functional items

- Unsupported browser (no SharedWorker): capability notice screen only; no in-tab fallback (D5 closed; old browsers unsupported).
- Admin controls (D-168) and security session/audit (D-117) UI surfaces follow their plans; routes/panels reserved here.
- Guided diagnostics (D-144), guided content scopes (D-158), image placement editing (D-110), gallery UX (D-088), image delivery (D-113), textgen piggyback (D-134): server seams exist/planned; UI adopts when implemented.
- Universe favorites/tags/sorts (D-164/D-165) query parameters and favorites ownership are server-plan inputs.
- Move/reposition and variant reachability affordances: show only where server permits; no dead actions.
