# Nuxt UI surface composition and internal skeletons

**Purpose.** Fixes each surface's regions, reusable component skeletons, grouping/purpose, and single-owner duplication rules for `ui/nuxtui`. Navigation/routes/hosts in [information-architecture.md](information-architecture.md); visual rules in [design-system.md](design-system.md); behavior in [functional-spec.md](functional-spec.md). **Status:** proposed seed pending approval. Not pixel-specific: implementation fills skeletons per this doc and the server contract; deviations require a doc update first.

## 1. Shared container skull (every surface)

```text
+-----------------------------------------------------------------------------+
| Global App Sidebar (outside container): New chat, Chats, Library,           |
| Connections, Settings, Starred (active chat), Activity, health, user        |
+-----------------------------------------------------------------------------+
| AppContainer header: Title/context .. context buttons .. Close/Back         |
+-----------------------------------------------------------------------------+
| Optional internal tabs: [Tab] [Tab] [Tab]                                   |
+-----------------------------------------------------------------------------+
| ContainerBody: single scroll region OR split panes (lists + detail)         |
|  - min-width constraints only; inner regions flex/grid/overflow-scale       |
|  - no nested page scroll; only lists/editor/detail pane scroll internally  |
+-----------------------------------------------------------------------------+
| ContainerFooter (when needed): context action buttons -- Save highlights    |
| when unsaved; dirty indicator/Cancel/Save/overflow destructive/error        |
+-----------------------------------------------------------------------------+
```

- Skeleton components: `AppContainer`, `ContainerHeader`, `ContainerTabs`, `ContainerBody`, `ContainerFooter`, `FormFooter`, `EditorShell` (record title + tabs + body + shared footer), `SplitPaneLayout` (1-3 panes with drag sliders/click collapse), `ListPane` (action bar + search + filters + internal scroll), `DetailEmpty` (text-only guidance when header owns CTA), `AppSidebar`.
- Variant rules: page = full viewport beside sidebar; panel = docked in chat side panel; dialog = overlay with internal scroll; window = popout of any surface body. A surface body is host-agnostic and never renders its own duplicate header/footer chrome.
- No page adds its own secondary header/toolbar when `AppContainer` already provides one; no surface duplicates Save/Cancel/Delete in multiple regions.

## 2. Chats home (`/`)

- Header: title `Chats`, context count; search + sort in body toolbar (no second search in header, no duplicate New chat button; sidebar owns New chat + opens `chats.new` dialog).
- Body: one chat list/table: title, Universe/Scenario, model/connection summary, updated time; row click opens; row overflow `Delete` only (confirm names chat). Loading skeleton rows; empty text + no duplicate CTA; inline error alert with Retry.
- Absent: last-chat hero card/duplicate Resume, grid+list duplicate views, active job controls (Activity owns).

## 3. Chat workspace (`/chat/:id`)

```text
Main Bar: [chat menu: Search, Branch, Chat settings, Context/Inspect, Export?, Delete]
          .. [left/right panel toggles] [Close chat] [Chat Name or Universe / Scenario]
+-----------------------+-------------------------------------------+-----------------------+
| Left Panel (collapsed | Context Bar: branch .. context usage ..   | Right Panel (collapsed|
| by default; tabs:     | status pill .. (Search strip when active) | by default; tabs:     |
| Party, Lore)          +-------------------------------------------+ Activity, Media,     |
| panel body            | Chat History header: Browse .. N Turns .. | Context)              |
| placeholder tiles     | buttons (jump latest, older/history)      | panel body            |
| for popped surfaces   | Timeline (ONE scroll): committed turns +   | placeholder tiles     |
|                       | current/live turn; bottom-aligned; never   | for popped surfaces   |
|                       | internal scroll inside a turn              |                       |
|                       +-------------------------------------------+                       |
|                       | Composer: [ textarea ] [ ~tokens ] [Send]  |                       |
|                       | [menu] [Connection Select] [quick actions] |                       |
+-----------------------+-------------------------------------------+-----------------------+
```

- Sidebar (global, outside this container): Starred quick-access entry focuses `chat.lore`'s Starred section; composer has no scratchpad/Starred button. Panel state/widths/tabs persist per chat/window; opening a panel never shifts or covers composer/timeline controls.

| Region | Contents | Single-owner rules |
|---|---|---|
| Main Bar | chat menu options, panel toggles, Close chat, chat name / universe / scenario label | no duplicate chat title/actions/status in other bars |
| Context Bar | active branch label (when branch metadata exists), context usage summary (tokens/window/budget; click opens `chat.context`), one chat sync/activity status pill; Search strip replaces secondary row only while searching | totals not repeated in History header; usage not repeated in composer (draft `~N` tokens is a different datum) |
| Chat History header | `Chat History`, Browse/Search trigger, total turns, jump-to-latest/older/history buttons, selection count when selecting | no duplicate search field; selection bar replaces header action group while selecting |
| Timeline | `ChatTimeline` + `TurnCard` list + current/live turn; history pager at top; anchored images; jump-to-latest pill | one scroll owner; committed rows only from server; provisional stages never canonical |
| Composer | `ChatComposer` (`UChatPrompt` shell): textarea, subtle draft token `~N`, Send/Stop/Stop&Send, menu, Connection Select, programmable quick actions | active text-job controls owned here/current turn card; no second connection picker, no vendor queue, no Starred/scratchpad button |
| Panels | `PanelRegion` left/right with drag slider + click collapse; tabs lazy-loaded; collapsed until toggled; popped surfaces show placeholder tile (title, "Popped out", Focus, Dock) | a surface appears once per workspace (no duplicated panel content); Activity not duplicated by dock/notifications |

### TurnCard skeleton (reusable; variants committed, current/live, greeting, media, user boundary)

- **Shell:** article card/row in timeline; optional avatar; never internal scroll (text/media/reasoning flow with the single timeline scroll). Selected state checkbox; latest/current variant keeps its action bar visible, older rows reveal actions on hover/focus.
- **Header:** turn position/time, owner/role badges (speaker/party/universe/phase), copyable ids behind overflow/details, action menu (Edit, Copy, Branch, Delete, Move/Delete range via selection, variant controls prev/next n/m, regenerate/continue/party per contract eligibility, Copy id/details).
- **Reasoning block:** `UChatReasoning` (vendor) with `auto-open=false`, `default-open=false` = **always precollapsed** when reasoning exists; body uses plain text, no markdown parsing, no internal scroll (override vendor max-height/scroll in theme); live-only (cleared at stage terminal/commit; committed cards never show it). Label indicates streaming state without auto-expanding.
- **Body:** markdown prose (streaming caret while live); grouped-party sections; inline stage error `UAlert` with human message/code/recovery; media slots where anchored.
- **Current/pending turn:** pending stage placeholders/status text; Stop control + streaming status/current content (Stop action from single owner rule; Activity row for this job is Open/status only); on completion becomes normal committed turn card; greeting variant = carousel change/edit/delete; universe main offers chained regeneration of children per contract; swipe/variant arrows use turn-overlay candidates non-destructively.
- **Media turn card:** collapsible media strip/card (fixed preview height) with status (queued/generating/error), variant arrows, fullscreen lightbox opener, inspector opener; action menu `Regenerate`, `Edit generation` (metadata), `Delete` per state; never edit image prompt inline outside inspector; images never enter rows/prompts.
- **Turn action bar:** `ChatComposer`-independent; only server-supported operations shown; disabled/hidden affordances state reason; destructive confirm counts computed live.

### Panel skeletons (default docked tabs)

- **Party (`chat.party`)**: member list (user + LLM characters) with roster add/remove/role/config, party settings (triggers, response modes, stages, reactions, max window) in one form with sticky footer Save; no live text rows (timeline owns live/committed stage text).
- **Lore (`chat.lore`)**: Starred section (pins, quick-create transient note quick edits via sidebar Starred entry, reorder, edit/remove, promote to lore) + chat lorebooks list/book entries using shared `EntryEditor` (insertion foundation: triggers, priority, surfaces/scope, transient, ignore-budget, recursion, Form/JSON inside General, sticky footer); dangling pins resolve missing/remove-only. Starred quick-entry focuses this section; no second editor in composer/sidebar.
- **Activity (`chat.activity` / global activity dialog)**: sections Active (running/queued jobs across owners, op/phase/attempt/retry/error, Open; Cancel only for jobs whose controls are not owned by another visible surface) and Completed (cap 50, clear, filters); media-completion thumbnail notifications appear here; toasts terminal-only; no separate notifications panel/dock/queue panel.
- **Media (`chat.media`)**: chat image gallery grouped by turn with count + Open turn, aspect-preserving tiles, paging; tile opens `media.lightbox`; error/missing placeholder; no delete outside inspector.
- **Context (`chat.context`)**: context inspector (budget + lore activation, read-only, explicit Refresh), payload preview (same contract, debug-gated), extension data viewer (generic table + trusted renderer + raw fallback), diagnostics links; no editing controls duplicated from Lore/Party.

## 4. Connections container (`/connections/:tab?`)

Tabs (registry): `Connections` | `Defaults` | `Global Queue` | `Images`.

- **Connections tab (master-detail skeleton):** left column = `ListPane` stack: `Secrets` (+ create action), `APIs` (+), `Connections` (+) each own search/filter/internal scroll; Connections pane has `Cache (X)` grouping toggle: enabled = grouped by cache identity ("Separate by Cache Group"), disabled = ungrouped list; right column = detail editor (empty until selection) using `EditorShell` + footer Save/Test/Delete; fields per server contract (API URL/mode/auth/header, connection type/model/tokenizer/context/concurrency/options/scroll/party/routing/headers, cache identity, role stars read-only summary). Delete guards surface reference errors inline.
- **Defaults tab:** role defaults list (normal chat, party response, party generation, universe reaction, image, image text, guided) each one connection picker + effective/source/clear-to-inherit; plus profile default attachment lists/prompt defaults/guided overrides/party defaults (sections per contract); one footer Save with dirty highlight.
- **Global Queue tab:** profile/global generation queue/adaptive settings (per contract) in form sections + footer Save, stored/effective/seed badges and clear-to-inherit where profile config.
- **Images tab:** profile image defaults (`image.*`) + image prompt keys (`prompting.image.*` per contract), form sections + footer Save.
- Editor for Secrets/APIs/Connections is a detail pane (not duplicate modal); destructive delete confirm; secrets write-only.

## 5. Library container (`/library/:kind?/:id?`)

- Header: title `Library`, kind tabs (Universes, Characters, Lorebooks, Promptbook, Quick replies) with counts if useful, overflow `Import` / `Export` / `Templates` / `SillyTavern import` (one Import/Export entry; SillyTavern/template dialogs only where applicable). No duplicate Import/Export buttons in list/editor panes.
- **Layout skeletons:** `SplitPaneLayout`; Lorebooks = 3-level example: books `ListPane` -> entries `ListPane` (search/filter, reorder/priority, enable/delete bulk with partial retry) -> `EntryEditor` detail; other kinds = 2-level: record `ListPane` (search/filter/sort, selectable, state survives filters) -> detail editor `EditorShell` with tabs:
  - Universe: Overview, Instructions (sets + post instructions), Scenarios (scenarios + greetings), Cast, Lorebook (embedded entries), Gallery, Advanced (JSON);
  - Character: Overview, Sheet (description/personality/example/notes/extra entries via shared entry editor), Gallery, Advanced (JSON);
  - Promptbook: entry editor; Quick replies: list reorder + editor.
- All editors share the insertion/entry editor foundation and one sticky footer (dirty, Save, Cancel dirty-only, overflow destructive Delete, conflict Reload/Overwrite, inline error/Retry); Form/JSON segmented inside General; guided launch button contextual in relevant editor only; no overlay+page duplicate editors (editor pane can open in a window via `library.editor` host).
- Responsive: below container threshold, list -> detail as slideover/page keeping list state; no horizontal overflow of controls (overflow into menu).

## 6. Settings container (`/settings/:tab?`)

- `PageContainer` title `Settings` + internal tabs registry: `Appearance`, `Scroll`, `Compression`, `Regex`, `Shared`, `Account`, `Admin` (admin-only internal sections/tabs: System, Companion, Compression server, Backup, Users, Audit), `Debug`, `About`; unknown/hidden tab redirects to Appearance. No separate Profile/Account/Users/Regex/Shared pages.
- Each tab uses shared form/editor shell sections with one footer action region (dirty highlight, Save/Cancel, conflict Reload/Overwrite, inline error/Retry) and stored/effective/default-seed badges + clear-to-inherit where profile config; raw JSON advanced inside sections. Account: derived auth status, password set/change/clear sole-account rule, sessions list/revoke, profile reset with keep-options confirm. Admin: contract fields/actions incl. pending-restore banner, CAS revision, last-admin and actor-password guards. Debug: toggles, sync/health summary, links to diagnostics; About: version/capabilities.
- Theme mode (system/light/dark) lives only in Appearance and persists in `ui.prefs`; no header/user-menu duplicate.

## 7. Dialog/overlay and auth skeletons

- `DialogContainer` instances: `chats.new` (single form order Universe -> Scenario -> Greeting -> Name -> Connection -> Promptbook extras -> Lorebook attachments; Create/Cancel; inline validation/busy); `chat.settings` (tabs General/History/Images/Regex; no Party tab, connection override read-only summary + "change in composer"); `guided.dialog` (fullscreen dialog; left stepper inputs/connection/brief/overrides + right request cards with preview/raw/frozen body/Accept/Dismiss/Retry/Cancel/diagnostics; footer Back/Next/Finish; host context projected identically to preview/generation; stale-host guard; close keeps requests; host Save only writer); `media.lightbox` (fullscreen viewer, zoom/pan, variant arrows, Esc closes topmost, missing placeholder); `media.inspector` (metadata/anchor/move/delete/regenerate per contract, mutations disabled while job active); confirms; shortcuts help; restore windows; import flows; `auth.step-up`.
- Auth pages: centered card (no chrome): login, setup (optional password + confirm), invitation accept, step-up screen; errors clear on input; sole passwordless auto-login hides sign-out; capability notice screen for missing SharedWorker/boot failure.
- Global overlays live once at app root via `useOverlay`; never duplicated per view; draggable dialog = `DialogContainer` draggable option (see design-system).

## 8. Ownership and duplication matrix (hard)

| Datum/control | Sole owner | Elsewhere only |
|---|---|---|
| Chat list/search/delete | Chats home | navigation links |
| New chat action | sidebar header primary -> `chats.new` | command palette action alias |
| Starred notes quick access | sidebar Starred entry focusing `chat.lore` Starred section | composer/timeline never duplicate editor |
| Active chat text generation Stop/Stop&Send + status | current/live TurnCard + composer | Context Bar status pill (read-only); Activity row Open/status |
| Background/other-owner job controls | Activity surface | owning local surface shows in-place artifact placeholder only; terminal toast |
| Connection override picker | Composer bottom row | Chat settings General read-only summary + hint; new-chat owns creation selection |
| Chat settings | `chat.settings` dialog (General/History/Images/Regex) | no duplicate fields elsewhere; Party stays `chat.party` |
| Party roster/settings | `chat.party` panel | timeline renders party stages; no Party tab in Chat settings |
| Starred notes + chat lorebooks | `chat.lore` panel | composer Starred button focuses panel (navigation only) |
| Chat images gallery | `chat.media` panel | timeline anchored images; lightbox/inspector dialogs |
| Context/payload/extensions/previews | `chat.context` panel | Debug settings read-only links; no inline duplicate |
| Chat search | Main Bar Search action -> inline strip | command palette covers navigation/profile-wide search separately |
| Role defaults | Connections > Defaults | read-only inherited summaries in pickers; no duplicate selectors |
| Profile behavior defaults | Connections > Defaults/Global Queue/Images; Scroll/Compression in Settings tabs | single field owner; clear/inherit shows source only |
| Entity records/editors | Library container (`library.editor`) | references elsewhere read-only or via owned dialog flows |
| Theme preference | Settings > Appearance | command palette navigation only |
| Theme scope/color, surfaces/nav/hotkeys | one registry each | consumers read registries only |
| Global health/outbox recovery | Global Menu status popover | no duplicate banners; inline errors stay in owning surface; terminal toasts only |

## 9. Placement audit (required per slice)

Compare rendered surfaces to this doc: every region/skeleton exists; every datum/control owned once (matrix); nothing duplicated back-to-back or overlapping (live turn/composer/panels/header); no duplicate empty-state CTA; no nested scroll inside turns; no raw palette/hand-rolled primitives (`scripts/check-design.mjs`); light/dark, 320px/200%, keyboard/focus, empty/loading/error, streaming zero-shift; screenshots for review only (never baselines). Fix before marking a slice `[x]`.
