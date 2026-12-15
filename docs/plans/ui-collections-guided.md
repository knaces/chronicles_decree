# Collections, libraries, and the guided split (P4B / D-167 + D-170)

**Status:** APPROVED (integration lock I-26..I-31, 2026-12-11). No source, TSX, CSS, or migration is authorized until the implementation sequence in [ui-integration-lock.md](ui-integration-lock.md) reaches P4B.

**Session:** P4B of [ui-refactor-roadmap.md](ui-refactor-roadmap.md). **Design contract:** [ui-design-spec.md](ui-design-spec.md) 1.8, 2.9, 3.8, 4.3, 5.2. **Problem statements:** [settings-ia-reorg.md](settings-ia-reorg.md) D5/D7 and the target-IA sketch; [connections.md](connections.md) Layout / Lists / Editor shell / Responsive / State and seams. **Consumes:** [ui-editor-shell.md](ui-editor-shell.md) 4.1-4.3, 4.6-4.11, 5.1, 5.5, 6, 12.1; [ui-foundation.md](ui-foundation.md) 7, 8, 13.2.

**Owns:** the collection contracts for Connections, quick replies, regex, lorebook, and Users; the five library surfaces (universe, character, promptbook, lorebook, guided); the entity write channels and their A-12 `updatedAt` token; the bulk/move boundary per operation; the guided split view and its request store.

**Does not own and does not re-plan:** `EditorShell`, `ActionRegion`, content bounds, `DraftController`, the leave guard, `assertCanSwitch`, the one tab map, the 760px container switch, or `CollectionWorkspace` (P4A); theme tokens, shell, rails, tab registry, windows, z-index, overlays (P2); router grammar and popout lifecycle (P1); chat settings behavior, the chat stream, the composer, and chat-scoped surfaces (P5); server schema beyond the A-12 `updatedAt` token.

---

## 1. Goal

Every unbounded collection and every library in the React UI is the P4A workspace plus a thin entity contract: one navigator and one detail (connections: three panels + one editor; lorebook: books list + entries list + one editor), one action region, one channel per server write. Guided creation becomes a true two-pane surface whose drafts survive close and reopen.

**Exit criteria.**

- Every collection in this page renders one `CollectionWorkspace` (lorebook adds its entries list inside the detail), one scroll owner per pane, one `ActionRegion`, and one channel whose granularity equals one server write.
- Quick replies and regex stay usable at 500+ rows: virtualized rows, a single detail editor, no page-length growth, and no always-expanded per-entry form.
- Connections keeps all three entity kinds and the cache navigation without rendering three editors or two action bars.
- Lorebook keeps its three panes (books, entries, editor) and one footer, and never renders an entry list of expanded forms.
- Each library renders save, export, duplicate, and delete from **one** footer; no wrapper action bar exists.
- Universe/character internal section tabs stay one level; the Form/JSON mode switch is not a second tab strip.
- Guided inputs and the request log are visible together at >= 760 container width, stack below, and never overlap at 760-1100.
- Guided inputs and requests survive window close/reopen; inserted changes live in the host draft store, and the host footer is the only save.
- The shipped Lit UI is untouched.

---

## 2. Scope and non-goals

**Scope:** the four owned tab-map rows (`connections`, `quick-replies`, `regex`, `users`), the universe/character/promptbook libraries, the lorebook book workspace, and the guided split.

**Non-goals (hard):**

- No shell, guard, bounds, save-model, or tab-map mechanism change. P4B adds only its four owned rows (which keep their P4A save models, including `users` = draft + commands) and widens `LibraryKind` with `lorebook`; no other row or mechanism changes.
- The standard footer is the default. A surface may opt out only with a declared reason in its surface definition (read-only, one-shot, or no commit action); Users, Connections, and Guided all keep it. Opt-out is not a per-page preference.
- No new wizard engine. The guided split reuses the step engine's pure behaviors (preview debounce, override diff, fit warning, source builders, name validation).
- No chat-settings behavior and no chat stream/composer work. The lorebook attachment set is preserved as a command; its chat window host is P5.
- No server schema beyond the A-12 `updated_at` columns and the file-envelope field. No bulk/reorder/lorebook-copy endpoints.
- No Lit edits. Lit remains the shipped default until the D-169 server changes land; afterward it is a source reference only, not served, tested, or promised runnable. The React source under `webui/app-react/` does not exist yet.

---

## 3. Verified current state and premise corrections

### 3.1 Corrections that change the plan

| # | Brief / P4A premise | Verified fact | Consequence |
|---|---|---|---|
| X-1 | "No quick-reply reorder endpoint today" | `POST /quickreplies/reorder {names}` exists (`httpapi.go:148`, `quickreply_routes.go:69-80`); the Lit UI already calls it (`settings-quick-replies.ts:259-270`). | Reuse it. No server work. The brief's alternative (sequential moves) is rejected. |
| X-2 | Regex bulk needs an endpoint decision | Regex has **no routes and no entity table**; rules live in `user.config.regex` and are written by one `PATCH /user` (`settings-regex.ts:69-84`, `profile.ts:170-197`). | Bulk enable/disable/delete/reorder are **one draft write**, not N calls. No endpoint. |
| X-3 | A-12 `expectedUpdatedAt` can cover every entity | `secret`, `api`, `connection`, and the `user` row have no timestamp column; lorebook book/entry timestamps exist but are not returned; universe/character/promptbook are files; quick-reply `updated_at` is unix seconds (same-second collision). | A-12 is narrowed to those writers: one additive migration plus an envelope field. The earlier content-hash proposal is withdrawn. See 7. This is the largest correction to P4A's 4.10 assumption. |
| X-4 | `lorebook-entry-editor.ts` is under `components/settings/` | It is `components/library/lorebook-entry-editor.ts`; the panes are `components/library/lorebook-views.ts`. | Targets and ownership in 6.5 are corrected. |
| X-5 | Regex renders every rule expanded | It already collapses by id (`regex-rules-editor.ts:453,612`); the defects are no virtualization, a page-length section stack, whole-set emits, and no single-detail focus. | Keep expand/collapse semantics; move to one detail editor. |
| X-6 | Library list header search exists | `library-shell.ts` has no footer; all three libraries set `own-search` and none listens to `library-search` (`library-shell.ts:88-98`), so the shell search path is dead. | The React workspace owns one search; the dead path is not ported. |
| X-7 | Guided store is cleared on close | `guidedDrafts.clear()` runs in **both** `connectedCallback` (`guided-wizard.ts:334`) and `disconnectedCallback` (`:352`); the store is a module-singleton `Map` with no persistence. | The React request store is host-keyed and never clears on mount/unmount; the host draft owns assembled changes. |
| X-8 | Quick-reply rename possible | Identity is the name; the name input is disabled while editing (`settings-quick-replies.ts:332`); the API upserts by name. | Rename is impossible; duplicate is the rename primitive. State it in the UI. |
| X-9 | "Identity allocation (date prefix + import byte)" | There is no import byte and the browser never builds a prefix. The server stamps a 3-char base36 UTC day code (`7L7`) plus an optional 4th slot char from `0-9@A-Z` (`7L70`), then `_` and the display. The browser sends raw names and strips the prefix for display only (`identity.go:32-64`, `naming.ts:4-9`). | Use the exact format; creation and collision handling are server-authoritative. |

### 3.2 Anchors consumed as-is

| Fact | Anchor |
|---|---|
| Connections already has an editor shell, virtualized lists, typed selection, and a cache aside | `settings-connections.ts:73-76,1373-1414`; `connection-editor-views.ts:55-74,188-275` |
| Connections row heights 56/56/60 and resetKeys include count | `connection-editor-views.ts:355,412,519` |
| Quick replies are a flat map with an inline form and 700px breakpoint | `settings-quick-replies.ts:135-139,273-373` |
| Regex is two fixed sections with client ids and whole-set emits | `regex-rules-editor.ts:17-31,298-307,614-668` |
| Lorebook is a 3-pane modal at 1180x780 with 250/260 splitters and a 900px stack | `chat-lorebook.ts:50-96,215-224,650-675` |
| Universe/character wrapper bars sit **after** the editor as siblings | `universe-library.ts:401-411,429`; `character-library.ts:427-436,458` |
| Character editor renders its own `<h3>` while the shell also renders one | `character-editor.ts:312`; `library-shell.ts:131` |
| Promptbook is a single inline form with save/reset/export/delete in one bar | `promptbook-library.ts:289-365` |
| Universe mode tabs + section tabs + nested character tabs coexist | `universe-editor.ts:804-815,874-881`; `character-editor.ts:313-318` |
| Guided body is `minmax(300px,380px) minmax(0,1fr)` at 820px breakpoint; Save is inside the left Review panel | `guided-wizard.ts:102-115,283-291,749-760` |
| Guided requests are non-streaming `POST /guided/card` with status pending/running/done/error and no retry | `guided-drafts.ts:13-26,125-162` |
| Library remote reloads do not remount unless the entity disappears; promptbook re-renders and clobbers the open form | `universe-library.ts:113-126`; `character-library.ts:153-164`; `promptbook-library.ts:88-99,319-364` |

---

## 4. Decisions

| ID | Decision | Rationale / rejected alternative |
|---|---|---|
| C-01 | **Channel granularity follows the UI entry, not the storage blob.** One `DraftChannel` per entity/rule for connections/quick replies/regex/lorebook/libraries. The regex writer merges one rule into the stored set on save; a set-level draft is rejected. | Users edit one rule, not a group; the server's whole-set storage is an implementation detail. Rejected: a group-save regex channel. |
| C-02 | **One active draft per collection surface.** A selection change runs `assertCanSwitch`; after Save/Discard the next entity loads. No background dirty drafts. | P4A 4.6/4.7 already defines switch; retention would add an LRU and a second guard vocabulary. |
| C-03 | **No collection registry or descriptor meta-layer.** Each collection module returns the base's `{rail,list,detail,selection,onSelect,bulk,channels}`; sharing lives in the base. | Nine collections share a lifecycle but not fields; a registry would be a second framework. |
| C-04 | **Connections uses a composite navigator, not a rail.** The list slot renders a left navigator: Secrets and APIs side by side (top), Connections below, with a `Cache (N)` grouping toggle in the Connections header. The detail is the editor; the footer is the standard `ActionRegion`. Below 760 the navigator becomes a section Select + one list -> detail. | Keeps the three kinds visible together and the cache grouped with connections (reviewer mockup); rejected: rail sections that hide two lists, and a fourth cache pane. |
| C-05 | **Lorebook is the one workspace with a detail-internal second list.** Books list + entries list + one entry editor; one footer. Compact stacks three levels. | Hierarchy is three deep; nesting a full workspace would create two footers. |
| C-06 | **Libraries use the workspace and one footer.** Save, export, duplicate, delete live in the footer; the wrapper bar is deleted. | Removes the double-bar defect by construction (P4A E-01/E-02). |
| C-07 | **Universe Form/JSON is a segmented control inside General, not a tab strip.** Section tabs stay one level. | "One level" is a hard invariant; the current two strips are the defect. |
| C-08 | **Users uses the standard footer.** The draft is the editable role; Save writes `PATCH /users/{id} {role}`; password, invite, and delete stay commands. Create is a dialog with the standard dialog footer. | The unified footer marks pending changes and keeps Save in view; no special no-footer surface (reviewer clarification). Rejected: command-only users. |
| C-09 | **Delete never needs a token; a 404 is success.** | Deletes are idempotent and named; a stale row is already gone. |
| C-10 | **Bulk operations are opt-in per collection.** Connections, users, and libraries have no bulk; quick replies bulk delete; regex bulk enable/disable/delete are per-entry commands; lorebook bulk enable/disable only. | Destructive bulk across cascading entities without endpoints is a defect factory. |
| C-11 | **Duplicate and export are disabled while the draft is dirty.** They act on the persisted entity. | Copying/exporting the stale server row while a draft is open is a silent lie. |
| C-12 | **Reset-to-shipped is per field only where a shipped baseline exists.** Promptbook reset is whole-entry today; per-field promptbook reset is deferred (a later server candidate). Connection image "use profile defaults" becomes a draft field action. | `promptbookView` returns only `shipped`/`edited` (`promptbook_routes.go:19-23`), not the preset values. No client-side baseline exists. |
| C-13 | **Guided inputs/requests live in a Zustand slice keyed by the guided window session; results merge into the host draft.** Closing the window never clears requests; a host save clears inserted results but does not cancel running requests; explicit reset/discard clears the session. | Fixes X-7 without a second draft; the host `DraftController` remains the only pending-change store. |
| C-14 | **Guided never writes the server.** Its stepper Finish merges results into the host draft and marks the changed fields/entries; the host footer saves. | One write owner; the guided window's footer is Back/Next/Finish, not a second host save. |
| C-15 | **Guided requests are session-only.** A page reload loses them; the log states so. | No server resume, no persistence layer; a fake "restored" request is worse than a clear loss. |
| C-16 | **New row is the create mode.** Index 0 in the list, detail in create form, Cancel runs the guard. Users is the exception (dialog). | Base contract 6/2.9; keeps one create vocabulary. |
| C-17 | **Guided is a floating window with a stepper**, launched from the regular flow: not a route, tab-map row, or host body mode. Universe = shell -> scenario -> greeting; scenario = scenario -> greeting; greeting = greeting; character = character. | Uses the P2 window host and the existing stepper; the split body is the window body. |

---

## 5. Base additions (on top of P4A, no shell change)

### 5.1 Collections keys

```ts
type CollectionId =
  | "settings:connections" | "settings:quick-replies" | "settings:regex" | "settings:users"
  | "library:universes" | "library:characters" | "library:promptbook" | "library:lorebook";

type EntryKey =
  | `secret:${string}` | `api:${number}` | `connection:${number}`
  | `qr:${string}` | `rx:${RegexSide}:${string}` | `user:${number}`
  | `book:${BookType}:${string}` | `entry:${string}:${string}`
  | `universe:${string}` | `character:${number}` | `promptbook:${string}`
  | `secret:new` | `api:new` | `connection:new`
  | `qr:new` | `rx:${RegexSide}:new`
  | `book:new` | `entry:${string}:new`
  | `universe:new` | `character:new` | `promptbook:new`;
```

- Selection is typed per collection, not a bare string; `pruneSelection` drops an id absent from a fresh load and selects the next row or empty. A `new` key is a create channel, is never pruned, and remembers the previous selection so Cancel/Discard returns to it. Users has no `new` key (create is a dialog).
- Selection survives filtering; when the selected row is filtered out the detail stays and the list header shows "selected item hidden by filters" plus a Show action that clears filters.
- Delete success prunes and selects the next row (base contract).

### 5.2 Channel factories

| Factory | Load | Writer | Used by |
|---|---|---|---|
| `entityChannel({read, write})` | list row or `GET` one, with `token` | `PATCH`/`PUT` one with `expectedUpdatedAt`; a regex writer merges the rule into the stored set | connections, quick replies, regex, lorebook entries, libraries |
| `createChannel({write})` | empty value, token `""` | `PUT` create; `409` name conflict maps to inline error | guided universe, new entity if upsert is unsafe |
| `commandChannel(ops)` | n/a | immediate op; no dirty state | duplicate/export/delete/test/attach, password/invite |

- Channel ids: `${surfaceId}#${entryKey}`. The store holds the active entity only (C-02); a host transfer keeps it.
- `token === ""` means "unsupported": the channel never renders conflict UI and writes unconditionally (P4A 4.10 last paragraph).
- Create channels are dirty when any field differs from blank; `Save`/`Create` runs validation before the write.

### 5.3 Sequential bulk runner

```
runBulk(items, op, {onProgress, concurrency: 1}) ->
  { ok: string[], failed: {key, message}[], cancelled: boolean }
```

- Serial by design; no parallelism, so a 100-row action does not open 100 sockets.
- Stops only on `AbortSignal`; a failed row does not stop the rest.
- Progress is reported per row; the ActionBar shows `N of M`.
- The caller prunes successes and keeps failures selected.
- If the open detail is dirty and its row is in the selection, the bulk action is disabled until Save/Discard; entering bulk mode runs the guard.
- A 404 on a row operation counts as success (the row is already gone); it is pruned, not reported as a failure.
- Caps: quick-reply bulk delete 100; lorebook bulk enable/disable 100. Above the cap the ActionBar shows "Select at most 100" and keeps Delete/Disable disabled.

### 5.4 Guided generation store (results insert into the host draft)

```ts
type GuidedKind = "universe" | "character" | "scenario" | "greeting";
interface GuidedRequest {
  id: string; kind: GuidedKind; label: string;
  body: GuidedRequestBody;            // frozen at start, reused by retry
  status: "pending" | "running" | "done" | "error";
  attempts: number; result?: GuidedResult; error?: string;
  accepted: boolean; createdAt: number;
}
interface GuidedState {
  byKind: Record<GuidedKind, {
    inputs: { connectionId: string; brief: string; refs: GuidedRefs; count: number; context?: GuidedContext };
    requests: GuidedRequest[];
  }>;
  start(kind, input): string; retry(id): void; dismiss(id): void; reset(kind): void;
}
```

- This store is for **generation only**: inputs, requests, statuses. It is a Zustand slice keyed by `guidedSessionKey = hostSurfaceId#hostEntityKey#kind`. A different host entity starts a fresh session. It never holds the generated universe/character/scenario/greetings as a second draft.
- The opener passes `{hostSurfaceId, hostEntityKey, kind, context, apply}`. `apply` is a store action (`applyGuided`), not a component closure; the window calls it by host key. If the host surface/entity changes while the window is open, `Finish` is disabled with `Host changed; reopen from the editor`.
- A successful host save clears the inserted results and their markers; it does not cancel running requests. A completed but not-yet-inserted result stays pending until Finish inserts it or `reset(kind)` clears it.
- **Accept** marks a generated result for insertion (it stays in the dialog). **Finish** validates and calls the host draft setters for every accepted result, then closes. Neither writes the server.
- The host `DraftController` Zustand slice owns the inserted result and every other pending change. The host's change-marker system marks exactly what changed; a guided-origin marker uses a variant shade; both clear on Save or Discard.
- No clear on window close; requests continue while the window is closed. Session-only (C-15). `reset(kind)` clears only generation inputs/requests; reverting inserted content is the host's Discard.

### 5.5 Surface ids

- `EditorSurfaceId` gains `library:lorebook` by widening `LibraryKind` with `"lorebook"`; the route entry is P1-owned. No shell change.
- Guided is a **floating P2 window with a stepper**, launched from the regular creation flow (universe create, scenario add, greeting add, character create). It uses one `guided` window kind (a specialized `WindowManager` variant) in the P2/P5 kind table. Generation lives in the window; the result inserts into the host draft. It is window-only: a transient `guided:<kind>:<hostEntityKey>` window id, one instance per host+kind, no route, no tab-map row, no popout. No second draft store.
- The four settings pages are registered in `settings/tab-map.ts` with the rows in 5.6; no other row changes.

### 5.6 Owned tab-map rows

| id | Label | Group | Scope | Save | Bounds | Note |
|---|---|---|---|---|---|---|
| `connections` | Connections | Generation | profile | draft + commands | fill | composite navigator, 3 entity kinds |
| `quick-replies` | Quick replies | Data | profile | draft + commands | fill | per-entity channel |
| `regex` | Regex rules | Data | profile | draft + commands | fill | per-rule draft |
| `users` | Users | Admin | admin | draft + commands | fill | role draft + standard footer; commands for password/invite/delete |

### 5.7 Reused modules and libraries (no new dependency)

| Need | Reuse | Note |
|---|---|---|
| Virtual rows | `@tanstack/react-virtual` (P2) | Fixed height, overscan 6; no variable-height rows |
| Reads and mutations | TanStack Query (P2) | Keys include collection + entity; a late response cannot apply to another key |
| List filtering/sorting | `pickVisible` semantics (`ui-pick-panel.ts:84-140`) | Ported as a pure helper; no Lit import |
| Split panes | Mantine `Splitter` (P2) | Books/entries/editor; the Connections navigator uses fixed panel proportions, no drag |
| Tabs (one level) | Mantine `Tabs` + P2 tab registry | Section tabs only; no second strip |
| Forms, dirty, validation | `@mantine/form` + P4A `useDraft` | Per-channel baseline |
| Dialog | `@mantine/modals` + P2 `discardGuard` | Create dialogs, confirms, guard |
| Buttons, menus, chips, badges | Mantine `Button`, `ActionIcon`, `Menu`, `Chip`, `Badge`, `Alert`, `Skeleton`, `EmptyState` | No new visual language |
| Regex validation/ids | `validateRegexRules`, `withRuleIds`, `newRuleId`, `flipTarget` (`regex-rules-editor.ts`) | Ported pure functions |
| Identity display | `identity.DisplayName` / `naming.ts` | Strip `^[0-9@A-Z]{3,4}_` for labels; never build a prefix in the browser |
| Connection defaults | `connectionDefaultRoles`, `assignedDefaultRoles`, `profileDefaultPatch`, `profileDefaultsPatch` (`state/connections.ts`) | Same writer path |
| Cache groups | `loadCacheGroups`, `cacheMembership` (`state/connections.ts`) | `GET /connections/cache-groups`, invalidated by `connectionsChanged` |
| Model/provider pickers | `ModelCatalog` / `ProviderCatalog` semantics | Cache key `(target,type,all)`; `force` bypasses only the key; a generation guard drops a late response for a previous target |
| Scope helpers | `allScopes`, `scopeSelection`, `scopeSummary` (`instruction-scope.ts`) | Pure; no element dependency |
| Guided sources/validation | `buildScenarioSource`, `buildGreetingSource`, `scenarioNameError`, `guidedTakenNames`, `guidedFitWarning` | Ported pure functions |
| Store | zustand (P2 state kit) | Guided slice; no new state library |

- No new runtime dependency is added by P4B. The Lit primitives are reference contracts only (6.1).

---

## 6. Per-collection contracts

### 6.1 Shared contract (consumed from P4A, not redefined)

- Rail 48 (optional), list 200-380 (`clamp(220px,22vw,320px)`), detail flex, footer 56.
- Rows: title, one meta line, <=2 badges, kebab; fixed 56 or 64; virtualize >50; overscan 6; `resetKey = query / sort / filters`.
- List header: search 150ms debounce, <=3 filter chips + overflow, sort menu, add, "N of M"; one line, never wraps.
- Detail: header/body/footer; body scroll resets on selection change; create mode uses the New row.
- Bulk `ActionBar` sits at the bottom of the list and replaces the footer.
- 760px container switch: list <-> detail with Back; selection and scroll preserved on return.
- Empty/loading/error/filter-empty use the P2 state kit; skeletons match `rowHeight`.
- The Lit `ui-virtual-list` / `ui-pick-panel` are reference contracts (fixed row height, overscan 6, resetKey, inert selection, `pickVisible` semantics), not imports; the React workspace uses `@tanstack/react-virtual` and ports the pure helpers. No variable-height rows; the `state/virtual.ts` variable helpers stay unused.
- Keyboard: listbox semantics, Up/Down, Enter, Home/End, type-ahead off; non-selectable rows are skipped.
- The page may extend `ActionRegion`'s left cluster with secondary commands (Test, Duplicate, Export); the region count and the primary Save slot are unchanged (P4A 4.2).
- The standard footer is the default for every P4B collection/library surface. An opt-out is allowed only when the surface declares a reason (read-only, one-shot, or no commit action); no P4B collection/library surface currently opts out. The left status marks pending changes and the right primary stays in view; the primary is enabled and accent-filled only when there is something to commit. Guided is a floating window with its own stepper footer; the host footer remains the only Save.
- No selection: the footer primary is `Add <entity>` (or `New book`/`New entry` at the lorebook level); Save and Delete are absent, not disabled. Create mode: the primary is `Create`.
- The New row is pinned at index 0 and is never filtered out. Entering create mode remembers the previous selection; Cancel/Discard returns to it.
- Creation is server-authoritative. Identity entities use the server prefix: a 3-char base36 UTC day code, an optional 4th slot char from `0-9@A-Z`, then `_` and the display (`7L7_Mira`, `7L70_Mira`). The browser sends a raw display name and never builds a prefix; it strips the prefix for display only (`identity.DisplayName`, `naming.ts`). **The target server policy is: creation hard-errors on a same-day same-display collision** for universe, character, lorebook book, and promptbook; only imports/copies may keep a source code or allocate a slot, under the import version rules. A different UTC day's same display is a new identity. P4B consumes the existing create/update routes and surfaces the server result; it adds no client collision policy and no create route. If a route currently allocates or upserts, the UI reflects the returned entity and does not claim a new item.
- A deliberate overwrite after an explicit confirm (universe Save as/Overwrite) is not a create collision; the hard-error applies to a create that did not choose overwrite.
- Upsert-route edits (promptbook, quick replies, secrets) check the loaded list before Save; if the identity is gone, hard error/Discard; do not recreate. A 404-capable route uses the 404 rule.
- All pending changes live in the P4A `DraftController` Zustand slice keyed by surface/entity. Guided, row switches, bulk commands, and child commands are producers; the store's baseline and token are the only dirty source. Changed fields/entries are marked; a guided-origin change uses a variant shade; markers clear on Save or Discard.
- Entering bulk mode runs the guard first when the open detail is dirty; the `ActionBar` carries the dirty dot. A bulk action that includes the open dirty row is disabled until Save/Discard.

### 6.2 Connections

**Navigator panels:** Secrets and APIs side by side (top), Connections below; `Cache (N)` grouping toggle in the Connections header (`N` = cache group count). The mockup's top strip (Connections/Defaults/Global Queue/Images) is the pre-P4A pane set; P4A's nav supersedes it, so it is not reintroduced as a second tab strip.

| Piece | Contract |
|---|---|
| Selection key | `connection:<id>`, `secret:<name>`, `api:<id>`; cache members resolve to `connection:<id>` |
| Row height | Secrets 56, APIs 56, Connections 60; cache group headers also 60 (one fixed height per list) |
| Navigator layout | left column `clamp(280px, 30vw, 380px)`; top row Secrets/APIs at 40% height, Connections below; Secrets/APIs are side by side above 340px navigator width and stacked below it (the list/detail switch stays 760); each panel has one internal scroll; the page never scrolls |
| Row content (Connections) | name; meta `API label / model`; type badge + `default` badge; star (leading) + kebab (copy, delete) |
| Row content (Secrets) | name; meta `account / in use / write-only`; kebab (delete) |
| Row content (APIs) | name (or `<protocol> API`); meta `protocol / #id / endpoint / N connections`; kebab (delete) |
| Row content (cache headers) | group header `model / provider / endpoint`; variant label + "separate cache"; member rows are connection rows with the type in the meta and at most two badges: `default` (if any) + `same-cache`/`separate-cache` |
| Panel headers | each: title + count + `+`; search row; filter/sort in a menu when the panel is under 200px (secrets: name/account; APIs: name/protocol; connections: name/type/model/API); Connections adds type filter and `Cache (N)` grouping toggle |
| Detail header | kind icon + title; type badge; default star (connections); test (connections/APIs) disabled while dirty with "Save first"; compact Back |
| Detail body | secret: name (read-only on edit), account, value (empty on edit; Save disabled until a new value is entered); API: name/protocol/endpoint/secret/auth/headers; connection: name, endpoint, type, model, upstream provider, tokenizer, concurrency, image, chat options, cache, party payload |
| Detail footer | left: status, Test (secondary), divider, Delete (danger); right: Cancel (dirty), Save. Test shows inline result; long provider errors scroll at 4em |
| Create | `+` per panel = New row at the panel top; secret/API/connection create forms; name editable on create; the server's create route is authoritative; the UI reloads/selects the returned entity; Cancel guarded |
| Commands | test connection, default-role popover (5 roles), duplicate connection (`POST /connections` with `COPY` name), delete |
| Bulk | None (C-10): secret deletes can 409 in use; API deletes orphan connections; no multi-kind selection |
| Reset | Connection image fields: "use profile defaults" sets the field in the draft (not an immediate save) |
| Empty | "No connections yet. Add a provider endpoint, a secret, and a connection." per panel |
| Cache grouping | `Cache (N)` toggles grouping the Connections list by cache group (`N` = group count; disabled at 0); group/variant headers are non-selectable; member rows are connection rows; selecting a member selects `connection:<id>`; the selected connection's group is marked; toggle is session-only; search/filter apply; ungrouped list otherwise; if the cache-groups query fails, show an inline error and keep the list ungrouped |
| Compact | navigator becomes a Section Select (Secrets/APIs/Connections) + one list -> detail; `+` and the cache toggle stay in the list header; the section picker guards if the detail is dirty |

**Invariants.**
- Three panels visible together at >=760; one editor; each panel has one scroll owner; the detail, footer, and guard are the base's.
- The cache is a grouping mode of the Connections list, not a fourth pane and not a draft.
- Secret values are write-only: editing requires a new value; the current value is never displayed or read back.
- Cache groups come from `GET /connections/cache-groups` and are invalidated by `connectionsChanged`; `cacheMembership` marks the selected group.
- The model/provider pickers keep the catalog semantics: cache key `(target,type,all)`, `force` bypasses key only, provider requests never send `protocol`, `filtered` is server-authored.
- Default-role changes write only the toggled role's leaves; a failure restores the previous badge state.

### 6.3 Quick replies

| Piece | Contract |
|---|---|
| Selection key | `qr:<name>` (name is identity) |
| Row height | 56 |
| Row content | name; meta `/shortcut / [category]`; shortcut/category badges; dirty dot on the active row |
| List header | search name/shortcut/category/text; category chips (top 3 + overflow); sort (position, name, category, updated); add; count |
| Detail header | name + shortcut badge; compact Back |
| Detail body | name (immutable after create), shortcut, category, text (textarea) |
| Detail footer | left: status, Duplicate, Export, divider, Delete; right: Cancel (dirty), Save |
| Create | New row; name editable; the server's create route is authoritative; Open is a convenience; Cancel guarded |
| Reorder | Up/Down in the row kebab or detail header; only when sort = position and no search/filter; sends one `POST /quickreplies/reorder {names}`; optimistic + rollback on failure; the response updates the open row's token/baseline |
| Names | Rename is impossible (X-8). Duplicate is the rename primitive; the name field explains it |
| Bulk | Delete only, serial, cap 100; partial failure keeps failures selected |
| Export | Client-side JSON download of all definitions (no server route); disabled while dirty |
| Empty | "No quick replies yet. Create reusable prompts." |
| Compact | list -> detail; reorder hidden; bulk bar replaces the footer |

**Failure copy.**
- Partial delete: `Deleted 3 of 5 quick replies. Could not delete: "alpha", "beta". Retry failed.`
- Reorder: `Could not save the new order. The previous order is restored.`
- Reserved `/image` shortcut: `The /image shortcut is reserved.`

### 6.4 Regex

**Rail sections:** From provider, To provider (counts). The section is fixed per rule; targets determine it.

| Piece | Contract |
|---|---|
| Selection key | `rx:<section>:<id>`; ids are assigned on load for id-less rules and persist on the next save |
| Row height | 64 |
| Row content | name; enabled switch (edits the rule draft); meta `N targets / destructive / block groups`; note excerpt; dirty dot |
| List header | search name/note/find; filters enabled/disabled + target + block group; sort run order (default) / name (view only); add; count |
| Detail header | name + section badge + enabled switch; compact Back |
| Detail body | name, note; from-side: boundaries, find, flags, replace, command, targets, capture_once; to-side: find, flags, replace, command, targets, capture_once, block-group checkboxes, older_than (enabled only with history) |
| Detail footer | left: status, Duplicate, divider, Delete (command); right: Cancel (dirty), Save (highlighted when dirty) |
| Channel | **One rule per draft.** Save merges that rule into the stored set and writes one `PATCH /user {config:{regex}, expectedUpdatedAt}`. The set is an implementation shape, not a group draft. |
| Selection change | Normal per-entity guard: a dirty rule runs `assertCanSwitch`; Save/Discard resolves before the next rule. |
| Create | New row per section; new rule gets an id, `enabled=true`; Save creates it by writing the set. |
| Bulk | Enable/disable/delete are per-entry commands; each applies the selected rules and writes the set once (one PATCH). No group Save; the ActionBar is count / Clear / Enable / Disable / Delete. |
| Reorder | Move is a command that writes the new array order; no draft; disabled when sort = name. |
| Import | File -> validate -> replace or merge the set; command with confirm; no group draft. |
| Export | Download the persisted set (command). |
| Duplicate | Command copies the rule with a unique name/id, writes the set, selects the copy; `copyToOther` flips targets and strips incompatible fields. |
| Cross-section | Changing targets to the other side is a validation error: `A rule's targets must all be on one side. Copy the rule to the other section instead.` |
| Empty | "No regex rules yet. Add a rule to rewrite saved text or patch the request." |

**Invariants.**
- The UI draft is one rule; Save writes the whole set because the server stores `user.config.regex` as a set. The writer normalizes the whole set (ids assigned to every rule) and replaces only the edited rule; other rules are taken from the latest loaded set.
- On profile 409, use the standard conflict path: reload the set, keep the rule draft, and let the user Save again; if the rule is gone, hard error. No automatic retry or global save.
- Save is per rule and highlighted when the rule is dirty; there is no global Save.
- If the edited rule is gone at Save, hard error; do not re-add it.
- The row enabled switch and the detail enabled switch edit the same rule draft; Save commits.
- Delete, bulk enable/disable/delete, reorder, import, and duplicate are commands; there is no group Save.
- Delete or import while the open rule is dirty runs the guard first; Delete force-closes only after confirm.
- A rule id is generated once and never regenerated on render; it is the per-chat override key.
- Validation runs before Save: find required, targets non-empty and same-side, `older_than >= -1`, to-side block group >=1, `older_than` requires history, from-side boundaries both-or-neither, RegExp compiles with `U` stripped.
- Existing expand/collapse is replaced by one detail editor; no global expand/collapse.

### 6.5 Lorebook (three panes, one footer)

**Surface:** `library:lorebook`, `bounds: fill`, no rail. Type filter (All/Chat/Universe/User) lives in the books list header. The attachment strip appears in the books pane when a chat context exists.

| Piece | Contract |
|---|---|
| Panes | Books 240-320, entries 240-320, editor flex; only the books and entries lists scroll; the editor body scrolls |
| Selection keys | The surface holds `selectedBook` + `selectedEntry`; the base's single `selection` is the entry key when an entry is selected, otherwise the book key. Selecting a book clears the entry; selecting an entry implies its book. `entryKey` is opaque (never split to recover the book). |
| Book row | 56; name; type badge; entry count; `attached` badge (chat context) |
| Entry row | 56; name; meta `cadence / keywords / probability`; badges `off`/`transient`; enable switch (open entry: edits the draft; other rows: command) |
| Books header | type chips; search; sort (type, name, count); add (user book only); count; attachment strip |
| Entries header | search; filters turn/keyword/probability; sort (name, turn, probability); add; book token total; count |
| Detail | entry header (name, enable as a draft field, badges), body (description, compressed rendering, triggers, placement/scope), footer (status, Duplicate, divider, Delete, Save) |
| Create | New book row (user only: `POST /lorebook?scope=user`); New entry row (`POST /lorebook/entry`); Cancel guarded |
| Book commands | export (user only; disabled while an entry draft is dirty), clear book (`DELETE /lorebook` for chat/universe), delete book (user; confirm count), attach/detach (user books, one `PATCH /chats/{id} {lorebook_refs}`) |
| Bulk | Enable/disable for book entries: serial `PUT`, cap 100, progress and partial failure; disabled when the open entry is in the selection and dirty; update rows locally, reload the book once at the end. Bulk delete is **not offered** (8.1) |
| Identity | Existing entry names are immutable; rename = duplicate. New entries take a name; duplicate writes a `COPY` name |
| Defaults | New book entry uses the editor `blankSpec`; card lorebook tabs keep their own defaults (no change) |
| Empty | "No books yet." / "No entries in this book." / "No entries match." |
| Compact | Three levels: books -> entries -> editor, Back at each; the footer adapts to the visible level (New book / New entry / Save+Delete); Back runs the guard when the editor is dirty; at <520 the field grid is one column |

**Invariants.**
- One editor; no entry list of forms.
- The open entry's draft (Zustand) owns `enabled` with every other pending field; the detail switch edits the draft. A row switch on a non-open entry is a command that writes only `enabled`; a row switch on the open entry is the same control as the detail switch and edits the draft. Bulk enable/disable is a command: disabled when the open entry is in the selection and dirty; on success it updates the open entry's baseline/token if included.
- The 3-pane book workspace edits book entries via `/lorebook/entry`; the universe/character Lorebook tabs edit the card's embedded map and save with the card. They are different stores.
- The base detail becomes two sibling regions (entries list + editor); each region has exactly one scroll owner. This is the only P4B deviation from the base detail contract.
- Compact keeps exactly one `ActionRegion`; its declared commands are level-scoped (books, entries, editor), so the region count never doubles.
- The books/entries splitters use the P4A Splitter contract; no custom drag code.
- Card-embedded lorebook tabs (universe/character) stay 2-pane and card-draft-owned; they do not share the book workspace's server writes.
- Entry validation lives in the channel (name required for new, description required, probability 0-100), not in the save handler.
- The `entryKey` remounts the editor when the selected entry changes and **never** on a server echo of the same entry.

### 6.6 Users

| Piece | Contract |
|---|---|
| Selection key | `user:<id>` |
| Row height | 56 |
| Row content | username; role badge; meta `invite pending / password not set / last login`; at most one status badge |
| List header | search username; role filter; sort username/role/last login; Create; count |
| Detail header | username + role badge; compact Back |
| Detail body | read-only identity (created, last login, password set, invite state); role select (draft) |
| Detail footer | left: status, divider, Delete (danger; typed confirmation when last admin); right: Cancel (dirty), Save (disabled when clean) |
| Create | Dialog (username, password or invite, role); <=3 fields; standard dialog footer (Create/Cancel); username collision is a server error shown inline; invite create shows the invite URL/token with Copy before closing; password create selects the user |
| Commands | Reset password (modal), reissue invite (shows the new URL/token), cancel invite, delete. Role is the draft, not a command |
| Bulk | None |
| Permission | Admin-only; non-admin never sees the row/page; deep link replaces to the first visible page |
| Empty | "No users yet." / "No matches for '<query>'." |

**Invariants.**
- Role is a one-field draft with a real baseline; the footer shows "Unsaved changes" and enables Save only when the role differs.
- Password and invite are commands; they never dirty the role draft.
- There is no `users` data domain; the collection refreshes after each command and on focus.
- Server rules (self-delete, last-admin, cascade) are authoritative; the UI mirrors them only as disabled reasons.
- `Account.updated_at` is not exposed; users have no conflict token. A save is last-write-wins for the single role field; a 404/409 shows inline and reloads.

### 6.7 Libraries (universe, character, promptbook)

| Piece | Universe | Character | Promptbook |
|---|---|---|---|
| Kind id | `library:universes` | `library:characters` | `library:promptbook` |
| Selection key | `universe:<name>` | `character:<id>` | `promptbook:<name>` |
| Row height | 64 | 64 | 56 |
| Row content | name; meta `N instructions / N scenarios`; source/tag badges | name; meta `source / persona`; tag badges | name; meta `placement / scope`; shipped/edited badges |
| List header | search name; source/tag filters; sort (`PICK_SORTS` + counts); add; count | search name/description/notes; persona/source/tag; sort + updated; add + import; count | search; referenced/placement; sort + updated; add + import; count |
| Section tabs | General, Lorebook, Images, Characters, Regex (one level) | General, Content, Extra Lore, Advanced (one level) | none |
| Mode switch | Form/JSON segmented control inside General (C-07) | none | none |
| Detail header | title (name) + badges; no actions | title + persona/source badges; no actions | title + shipped/edited badge |
| Detail body | sections; lorebook tab is the 2-pane card map; characters tab embeds the character editor; images gallery; regex rules | description/notes as fixed entries; extra lore 2-pane; gallery; config JSON | text, note, placement, scope; created_by/version read-only |
| Detail footer | status, Duplicate, Export menu (JSON/Bundle), divider, Delete; Cancel (dirty), Save | same | status, Duplicate, Export, divider, Delete, Reset to shipped; Cancel (dirty), Save |
| Create | New row; create form; child tabs (Images/Characters) disabled with "Save first"; Cancel guarded | New row; create form; Images hidden until saved; Cancel guarded | New row; create form; no section tabs; Cancel guarded |
| Save | `PUT /universes/{name}?overwrite=true` + token | `POST /characters` / `PATCH /characters/{id}` + token | `PUT /promptbook/{name}` + token |
| Duplicate | `POST /universes/{name}/copy` | create with the payload as `COPY` | `PUT /promptbook/{name} COPY` |
| Export | JSON + bundle | JSON + bundle | JSON |
| Delete | confirm `N scenarios, N characters` in the card; select next | confirm name; select next | confirm name; select next |
| Reset | none | none | whole-entry `POST /promptbook/{name}/reset` (C-12) |
| Bulk | None | None | None |

**Invariants.**
- One footer; no wrapper action bar (`universe-library.ts:401-411`, `character-library.ts:427-436` are not ported).
- One title node per surface: the shell header owns it; the character editor's own `<h3>` is removed (`character-editor.ts:312`).
- The editor never reads its binding from the list entity; it reads the draft. A remote reload updates the list, not the open draft (fixes the promptbook clobber).
- Guided changes are merged into the host draft and marked by the generic change system with a guided-origin shade; the host footer saves them. Guided never creates a second draft or footer.
- Child commands (character card CRUD, gallery, card lorebook/regex edits) merge their server response into the draft; parent Save is disabled while a child request is in flight; duplicate/export/delete are disabled while the draft is dirty.
- A child command that writes the same card returns a new card/token (or the channel re-reads one) and the channel adopts that token without a conflict; only another window/surface is a conflict. Without this, the parent Save would 409 against its own child write.
- If the card is gone at Save (404), the save hard-errors and the draft stays; do not silently recreate. Offer Discard, and Save as new (new name) only as an explicit user action.
- The embedded character editor in the universe Characters tab renders its sections as a segmented control or accordion; it never adds a second section tab strip. The top-level character library keeps its four tabs.
- Card regex rules are part of the card draft, not the profile Regex page; they share validation and the rule form, not the channel.
- JSON mode parses on switch and on Save; invalid JSON blocks Save with an inline error.
- Section tab state survives save but resets on selection change; the editor is not remounted by a save (remove the `_charEpoch` bump on save).
- Create mode is exitable: Cancel runs the guard; Discard returns to the previous selection or empty detail.
- The dead `library-search`/`own-search` path is not ported: one workspace search state drives the list.
- The promptbook scope control is draft state, not an uncontrolled element; a new entry starts at all scopes and selection changes reset it.
- The library footer extends `ActionRegion`'s left cluster with Duplicate and Export; the right-side Save remains the only filled primary.

---

## 7. Entity write channels and A-12

### 7.1 The narrow `updatedAt` contract

P4A 4.10's token exists only for the writers that need a conditional write; the earlier content-hash proposal is withdrawn. Verified: `secret`, `api`, `connection`, and the profile `user` row have no timestamp column (`storage/schema.go:23-57`); lorebook book/entry timestamps exist but the API does not return them (`lorebook_routes.go:24-38`); universe/character/promptbook are files; quick-reply `updated_at` is unix seconds and would collide for two writes in one second.

**A-12 contract (additive, one migration, not a project-wide verification system):**

- One profile migration (v22) adds or precises `updated_at` on `user`, `api`, `connection`, `quick_reply`, `lorebook_book`, and `lorebook_entry`, as RFC3339Nano text or an integer revision.
- Every read of those entities returns `updated_at`/`updatedAt`; every conditional write accepts `expectedUpdatedAt` and returns the new value.
- Universe, character, and promptbook carry an additive `updated_at` field inside the persisted JSON envelope. A missing value is a null token; the first save writes it unconditionally.
- Mismatch -> `409 {code:"conflict", error, current, updatedAt}`. Absent token -> unconditional write (today's behavior).
- The client never compares tokens; `DraftController` treats a mismatch as `ConflictError`.
- Deletes do not take a token; `404` is success (C-09).
- Secrets are **excluded** (write-only; a token would be an oracle). Secret writes stay unconditional; the list reloads name/account.
- Users/account are **excluded** (last-write-wins); the one-field role draft has no conflict UI.
- Every other entity is excluded: no token, no conditional write, no conflict UI.
- The chat attachment set is excluded: one `PATCH /chats/{id} {lorebook_refs}` full-array replace; explicit commands, no draft.
- `PATCH /user` (profile config, regex) uses the same `expectedUpdatedAt`; scoped reconciliation (P4A 4.10) applies only there.
- A child command that writes the same card returns or re-reads the new token; the channel adopts it as same-surface reconciliation, not a conflict.
- Any command that writes the open entity (row toggle, bulk, reorder, child CRUD, gallery, card regex/lorebook) adopts the returned/re-read token as the channel's baseline token while keeping its dirty values. A command never leaves the open channel holding a stale token.
- A `404` at Save is not a create: the save hard-errors, the draft stays, and only an explicit user action may Save as new; never silently resurrect a deleted entity.
- Create collisions are server-authoritative. Identity entities use a 3-char base36 UTC day code plus an optional slot char from `0-9@A-Z`, then `_` and the display; the server stamps or allocates it, and the browser never builds a prefix. Creation hard-errors on a same-day same-display collision for universe, character, lorebook book, and promptbook. Only imports/copies may keep a source code or allocate a slot, under the import version rules.
- P4B adds no create routes and changes no create behavior. It consumes the existing routes, surfaces the server result/error, and reloads/selects the returned entity. The target create policy is recorded in 15.1 for the server owner; the UI does not invent a collision policy.
- Until A-12 lands, the channel token is `""`, writes are unconditional, and the conflict UI stays off; the UI ships without it.

| Route family | Read token | Conditional write | Notes |
|---|---|---|---|
| `GET/PUT/DELETE /quickreplies/{name}`, `POST /quickreplies/reorder` | per row `updated_at` | entry PUT | Reorder is a command; its response returns the new order and the client adopts the reloaded row timestamps |
| `GET /lorebooks`, `GET /lorebook`, `GET/POST/PUT/DELETE /lorebook/entry` | per book/entry `updated_at` | entry PUT; book PUT/DELETE | Book and entry responses gain the timestamp |
| `GET/POST/PATCH/DELETE /apis` | per API `updated_at` | PATCH | Additive column |
| `GET/POST/PATCH/DELETE /connections` | per connection `updated_at` | PATCH | Copy is a create (no token) |
| `GET /universes`, `PUT /universes/{name}` | envelope `updated_at` | PUT | Replaces `?overwrite=true` for the editor; a missing value is a null token |
| `GET /characters`, `POST/PATCH /characters` | envelope `updated_at` | PATCH | Create has no token |
| `GET/PUT /promptbook`, `POST /promptbook/{name}/reset` | envelope `updated_at` | PUT | Reset returns the restored entry + token |
| `GET/PUT/PATCH/DELETE /secrets` | none | none | Excluded (write-only) |
| `GET/PATCH/DELETE /users` | none | none | Role is a one-field draft; no token, last-write-wins |
| `PATCH /chats/{id} {lorebook_refs}` | none | none | Command; full-array replace |

**Server files (A-12 phase, separately authorized):** the v22 profile migration, the read/write response fields on the route files above, a shared `409` writer, `conditional_test.go`, and per-route tests. No content hashing and no storage change beyond the additive columns and the file-envelope field.

### 7.2 Write channels per collection

| Collection | Channel | Load | Writer | Guard on selection |
|---|---|---|---|---|
| Connections | per secret/API/connection | list row + token (secret `""`) | `PUT /secrets/{name}`, `PATCH /apis/{id}`, `PATCH /connections/{id}` | Yes |
| Quick replies | per name | list row + token | `PUT /quickreplies/{name}` | Yes |
| Regex | per rule | list/rule + profile token | `PATCH /user {config:{regex}, expectedUpdatedAt}`, merging the one rule into the set | Yes |
| Lorebook | per entry | book detail entry + token | `PUT /lorebook/entry` | Yes |
| Users | per user (role) | list row, token `""` | `PATCH /users/{id} {role}` | Yes (role draft) |
| Universe | per card | `GET /universes/{name}` + token | `PUT /universes/{name}` | Yes |
| Character | per card | `GET /characters/{id}` + token | `PATCH /characters/{id}` | Yes |
| Promptbook | per entry | list row + token | `PUT /promptbook/{name}` | Yes |
| Guided universe | create | empty, token `""` | `PUT /universes/{name}` | n/a |

### 7.3 Delete, duplicate, export, new, reset

| Action | Rule | Confirm | Disabled while dirty |
|---|---|---|---|
| Delete | Command; closes the draft with `force`; selects next; 404 = success | Entity name + blast radius (uses/entries/card counts) | No (delete is explicit); a dirty draft is force-closed |
| Duplicate | Command on the persisted entity; create with `COPY` name | None | Yes (C-11) |
| Export | Command on the persisted entity; client JSON for quick replies/regex; server export for libraries/lorebook | None | Yes (C-11) |
| New | New row (dialog for users); create channel; Cancel guarded | n/a | n/a |
| Reset to shipped | Promptbook whole-entry; connection image per-field; all others none | Whole-entry reset confirms | Disabled while dirty; Save or Discard first |

---

## 8. Bulk, move, and endpoint boundaries

### 8.1 Decision table

| Operation | Today | Decision | Boundary / failure copy |
|---|---|---|---|
| Quick-reply reorder | `POST /quickreplies/reorder` exists | **Reuse endpoint**; one request with the full name array | Failure: previous order restored + `Could not save the new order.` |
| Quick-reply bulk delete | None | **Sequential client DELETEs** (serial, cap 100) | `Deleted N of M. Could not delete: <up to 3 names> (+K). Retry failed.` |
| Quick-reply export | None | Client JSON | n/a |
| Regex enable/disable/delete/reorder | None | **Per-entry commands**, each writing the set once (`PATCH /user`) | Atomic per command; no group Save; standard save Alert |
| Regex import/export | None | Client file + one PATCH command | Validate before write; import version rules; no partial |
| Lorebook entry enable/disable (book entries) | None | **Sequential PUTs** (serial, cap 100) | `Updated N of M entries. Failed: <names>. Retry failed.` Update rows locally; reload the book once at the end; disabled when the open dirty entry is selected |
| Lorebook entry bulk delete | None | **Deferred**; per-row delete + `Clear book` only | Would need `POST /lorebook/entries/bulk-delete {names}` (a later server candidate); not in P4B |
| Lorebook attachments | Full-array PATCH | **One PATCH** | Atomic; failure restores the previous chips |
| Connections/APIs/secrets bulk | None | **None** | Cascading deletes and in-use 409s make bulk dishonest |
| Users bulk | None | **None** | Admin operations are per-account |
| Libraries bulk | None | **None** | Entity deletes cascade; one editor per entity |

### 8.2 Boundary statement

- No new server route is planned for P4B except A-12. Sequential operations are bounded to 100 rows and report partial failure; they never silently complete half the selection.
- Create collisions and Save-on-missing (404) are server-owned outcomes. P4B adds no create route; the UI surfaces the existing result/error and reloads/selects the returned entity. It never invents a collision policy or claims a new item when the server updated one.
- A future bulk endpoint is justified only if telemetry shows the 100-row operation is common; the candidate names are recorded above, not scheduled.

---

## 9. Guided split

### 9.1 Anatomy

Guided is a **floating P2 window with a stepper**, launched from the regular creation flow. It is not a route, tab-map row, host body mode, or a second draft. The window has P2 chrome (title, move/resize, close), a stepper, a split body, and a `Back`/`Next`/`Finish`/`Cancel` footer. `Finish` closes and inserts the accepted results into the host draft; the host footer remains the only Save.

```text
+--------------------------------------------------------------------------+
| WINDOW TITLE  Guided: <universe|scenario|greeting|character>   move/close |
| STEPPER  Shell > Scenario(s) > Greeting(s)  (or a single step)            |
+---------------------------------+----------------------------------------+
| INPUTS  clamp(300,34%,420)      | REQUESTS flex (min-width:0)             |
|  connection picker              |  request card (status, preview, accept) |
|  brief / refs / count           |  request card ...                       |
|  Generate                       |  empty / error / retry                  |
+---------------------------------+----------------------------------------+
| WINDOW FOOTER   Back | Next | Finish / Cancel                            |
+--------------------------------------------------------------------------+
```

- Window-only: P2 `FloatingWindow`/`WindowManager`, default about 960x720, min 320x240; one instance per host+kind (`guided:<kind>:<hostEntityKey>`); no popout, no route, no tab-map row. Register one `guided` window kind as a specialized `WindowManager` variant (P2/P5 owns the kind table); it is not a route.
- Container queries on the window body, not viewport media queries. The window width drives the compact switch.
- >=1100: two panes `minmax(320px,34%) minmax(0,1fr)`; the connection picker sits in the inputs header.
- 760-1099: `minmax(300px,min(420px,36%)) minmax(0,1fr)`; same picker placement.
- <760: one column; inputs first, request log below; one scroll owner; `View requests (N)` jumps to the log.
- Hosts: regular universe create, regular scenario add, regular greeting add, regular character create. The window floats over the host; the host draft is the target.
- `Finish` inserts and closes; it is not a save. The window's `X` closes and keeps the generation session for reopen; `Cancel` closes without inserting and clears the session after a confirm when requests exist.

### 9.2 Panes

**Inputs (left):**
- Per kind: universe = shell brief + Generate, scenario brief + lore/cast toggles + count 1-4 + Generate, greeting brief + Generate, plus a read-only host draft context (accepted shell/scenarios) shown for reference.
- The scenario count starts N independent requests, one card per scenario (labels `Scenario 1..N`), each with its own status.
- Character = brief + Generate; single step; Finish inserts into the character create draft.
- Scenario = brief + refs + count + Generate (context card name shown read-only).
- Greeting = optional brief + refs + existing-greetings hint + Generate.
- Prompt/preview controls (template/schema overrides, token/fit warning) stay in a collapsible "Prompt" section under the brief.
- Generate is disabled with a reason: no connection, empty brief (except greeting), over context, or nothing to base on.
- `Retry` re-sends the request's frozen body; `Generate` uses the current inputs. A retry never silently adopts a changed brief or context.
- Greeting Generate requires an accepted scenario in the window (accepted results count even before Finish); the inputs pane has a scenario selector (first accepted by default).
- The universe name/note are edited in the host, not the window; the window only generates and inserts.
- The request log shows the current step's requests; previous steps show an accepted summary/badge. The host draft context is read-only.
- Accept marks a result/selection inside the window; `Finish` inserts into the host draft and marks the changed fields/entries. The host footer remains the only Save.

**Requests (right):**
- One card per request in creation order. Card: kind label, status badge (queued/running/done/error), `attempt N`, brief excerpt, result preview, actions.
- Error: inline reason + `Retry` + `Dismiss`.
- Done: `Accept` (secondary) + `Dismiss`; accepted cards show an `accepted` badge and disable Accept.
- Scenario/greeting: the preview is editable in the card (scenario fields, greeting textareas) before Accept.
- Empty: `No requests yet. Describe what you want and generate.`
- Session note: `Requests live in this tab. A reload clears them.` shown only when requests exist.

### 9.3 Window finish and host commit

| Guided kind | Stepper | Window Finish | Host footer |
|---|---|---|---|
| Universe | Shell -> Scenario(s) -> Greeting(s) | inserts the accepted shell/scenarios/greetings into the host universe draft | Create universe |
| Scenario | Scenario -> Greeting(s) | adds the accepted scenario and its greetings to the host universe draft | Save universe |
| Greeting | Greeting | replaces or adds greetings in the selected host scenario | Save universe |
| Character | Character | inserts into the host character create draft | Create character |

- `Next` is enabled only when the current step has an accepted result: shell before scenario, scenario before greeting. Character and greeting are single-step.
- `Finish` is disabled until at least one accepted result exists. It closes the window and focuses the first inserted change in the host.
- The window footer is `Back`/`Next`/`Finish`/`Cancel`; `Finish` is the only filled button and never writes the server.
- The host footer is the only Save. Finish leaves the host draft dirty and marked; the host Save persists.
- The window's `X` closes and keeps the generation session for reopen; `Cancel` closes without inserting and clears the session after a confirm when requests exist.
- The window status shows `N running / N done`; the host status shows pending changes and guided-origin marks after Finish.
- Host save while a request runs is allowed; it does not cancel the request. The host status shows two distinct markers: `pending generations` (color A) and `unsaved changes` (color B). A completed result stays pending until Finish inserts it (the host becomes dirty again) or the user resets. If a create/rename changes the host key, close the window and show `reopen from the editor`; the session remains keyed to the old host.

### 9.4 Finish/insert rules

- Universe: replaces the host universe draft shell; if accepted scenarios exist, confirm `Replacing the shell clears N accepted scenarios.`
- Scenario: validates `scenarioNameError` against the host draft and within the batch; appends clones to the host universe draft; rejected names keep the card open with the error.
- Greeting: replaces the selected scenario's `first_messages` in the host draft with trimmed non-empty strings; requires a selected scenario.
- Character: inserts into the host character create draft; name is required.
- Finish applies every accepted result and marks the changed fields/entries with the generic change marker (guided-origin shade); Save/Discard clears it. Cancel inserts nothing.

### 9.5 Generation vs result insertion

- Generation and result insertion are separate. The guided generation store (5.4) holds inputs and requests; the window's `Finish` calls the host draft setters; the host `DraftController` Zustand slice owns the inserted result and every other pending change.
- The guided window has its own `Back`/`Next`/`Finish` footer. It is not a save, and there is no `guided:*` route, tab-map row, or second draft. The transient `guided:<kind>:<hostEntityKey>` window id only enforces single instance per host+kind.
- Reuse the engine's pure behaviors, ported to `src/guided/engine/`: 350ms preview debounce + sequence guard, override diff + revert, `guidedFitWarning`, `buildScenarioSource`, `buildGreetingSource`, `scenarioNameError`, `guidedTakenNames`.
- Reuse the existing stepper: universe = shell -> scenario -> greeting; scenario = scenario -> greeting; greeting = greeting; character = character. The old scenario/greeting/character dialogs become guided window steps with a context prop (`card`, `scenario`, `existing`).
- Save is the host's normal save (Create universe / Create character / Save universe); the window never writes the server. A 404/409 uses the host's save outcomes and the same-surface token rules.
- A successful host save clears the guided-origin markers and the inserted results; running requests continue and stay pending. A completed result can be inserted later, which dirties the host draft again; `reset(kind)`/discard clears the session.

### 9.6 No overlap at 760-1100

- `min-width:0` on the window, both panes, every card, and the connection picker.
- No fixed 520px hint, no 220px picker min-width in the header; the picker is full-width inside the inputs pane below 1100.
- Card header `min-width:0`: title truncates, badges do not wrap; the actions overflow into a kebab below 520px card width.
- Footer primary keeps its label down to 400px container; secondary actions become icon buttons below 560.
- Merge test widths: 760, 761, 900, 1099, 1100, plus 760 with a 120-character connection name; assert two panes, no horizontal scroll, no footer/card overlap.

---

## 10. State coverage

| Surface | Empty | Loading | Error | Filter-empty | Create | Bulk | Selection hidden |
|---|---|---|---|---|---|---|---|
| Connections | No connections yet | 3-panel skeleton rows at 56/60; editor skeleton | list ErrorBlock keeps selection; test result inline | `No matches for "<q>".` + Clear | New row per section; cancel guarded | none | detail stays; header says hidden |
| Quick replies | No quick replies yet | 56px skeleton rows | list error + retry; save error in footer | Clear filters | New row; name editable | delete, cap 100 | detail stays |
| Regex | No rules yet | 64px skeleton rows | save error in footer; validation inline | Clear filters | New rule row per section | commands enable/disable/delete | detail stays |
| Lorebook | No books / no entries | pane skeletons; editor skeleton | panel error + retry; entry save error in footer | Clear filters | New book / New entry | enable/disable entries, cap 100 | entry stays |
| Users | No users yet | 56px skeleton rows | list error; role save error in footer; command error inline | Clear filters | dialog | none | detail stays |
| Universe | No universes yet | list + editor skeleton | list error; save error footer | Clear filters | New row; cancel guarded | none | detail stays |
| Character | No characters yet | same | same | Clear filters | New row; cancel guarded | none | detail stays |
| Promptbook | No entries yet | same | same | Clear filters | New row; cancel guarded | none | detail stays |
| Guided | No requests yet | queued/running card skeleton | card error + Retry; save error footer | n/a | n/a | n/a | n/a |

**No selection:** the detail is an `EmptyState` with Add; the footer primary is Add `<entity>`; Save and Delete are absent. Create mode: the New row is selected and the primary is Create.

**Shared states:** clean/dirty/saving/saved/save error/invalid/conflict/compact/host transfer/offline follow P4A 3.8 and 4.9-4.10 verbatim. Admin pages are absent for non-admins; a deep link replaces to the first visible page.

**Conflict coverage by channel:** quick replies, connections/APIs, lorebook book/entry, universe, character, and promptbook use the A-12 row or envelope `updatedAt`; profile config and regex use the profile `user` row token; secrets and users have no conflict UI (X-3, C-09).

---

## 11. Tests

All React paths are prospective: `webui/app-react/src/...`. Tests use Vitest + happy-dom for behavior; the width matrix is recorded manually in the review thread (happy-dom cannot compute layout).

### 11.1 Contract and store tests (Phase 1)

| File | Cases |
|---|---|
| `collections/keys.test.ts` | every key format including `new` variants; prune after delete; selection survives filter; previous selection restored on create cancel; cache member resolves to connection |
| `collections/identity.test.ts` | `^[0-9@A-Z]{3,4}_` stripped for labels; browser never builds a prefix; universe/character/lorebook/promptbook create uses the server result (409 or canonical name); quick reply/secret/API/connection create reloads/selects the server result and never claims a new item when the server updated one |
| `collections/bulk.test.ts` | serial order; partial failure keeps failures; abort; cap refusal; progress counts |
| `collections/channels.test.ts` | entity/set/create load+write; `token:""` = unconditional; 409 -> conflict; 404 delete = success; dirty = baseline diff |
| `guided/store.test.ts` | start/retry/accept/dismiss; request survives unmount/remount; no clear on mount; `discard` clears; attempts increment; accepted cannot retry; session-only reset |
| `settings/tab-map.test.ts` | four owned rows; users save model draft + commands; unknown id replacement unchanged |

### 11.2 Collections (Phase 2)

| File | Cases |
|---|---|
| `settings/collections/connections.test.tsx` | three panels visible at desktop; each kind list+editor; compact section Select; cache toggle groups connection rows; cache member selects connection; secret edit requires a new value; test disabled while dirty; secret in-use 409 copy; default-role write touches only toggled leaves + rollback; create cancel guard; create surfaces the server response and reloads/selects; no selection shows Add primary; no ActionBar; one editor |
| `.../connections-rows.test.tsx` | row content/heights 56/56/60; cache group header 60; typed keys; resetKey on query+count+type |
| `.../quick-replies.test.tsx` | 500 rows virtualized; search/category filter/sort; reorder disabled under filter; reorder body = full names; optimistic rollback; reorder updates the open row token, so a later Save does not 409; bulk partial delete (3 of 5) keeps failures; export JSON; name immutable after create; create collision is a server hard error (identity allocation or 409), not a silent upsert |
| `.../regex.test.tsx` | 500 rules virtualized; per-rule draft: edit A + Save = one PATCH merging A into the set; Save is highlighted when dirty and there is no global Save; row switch with a dirty rule runs the guard; 409 uses the standard conflict/reload path; missing rule at Save hard-errors; bulk enable/disable/delete is a command (no group Save); import replace/merge; validation matrix; target-side error; reorder command; ids stable |
| `.../users.test.tsx` | standard footer; role draft dirty enables Save, clean disables it; Save writes only `{role}`; password/invite are commands and do not dirty; invite create shows the URL/token; create dialog with standard footer; self/last-admin disabled reasons; admin gate; list/search; refresh on focus |

### 11.3 Libraries (Phase 3)

| File | Cases |
|---|---|
| `library/universes.test.tsx` | one footer, no wrapper bar; section tabs one level; JSON is not a tab; create cancel guard; create collision is a server hard error/identity allocation; duplicate/export disabled dirty; child character command merges and adopts the new token; child-command-then-save does not 409; 404 at save hard-errors and keeps the draft; embedded character editor has no second tablist; card regex is card draft; guided accepts merge into the host draft and mark changes; save not remount; dirty selection guard; conflict; 0/1/50/500 |
| `library/characters.test.tsx` | no double heading; description/notes adapters preserved; extra lore tab; gallery command adopts the new token; embedded tabs when hosted; create/save/delete/export; remote reload does not clobber the draft; dirty guard |
| `library/promptbook.test.tsx` | one footer; shipped/edited badges; reset whole-entry; remote reload does not clobber; gone-entity state blocks Save; create; scope control controlled + reset on new |
| `library/lorebook.test.tsx` | 3 panes; book/entry keys; entryKey remount only on selection; the open entry switch edits the draft; a non-open row switch is a command; bulk enable is a command and updates the open clean entry token; row switch on a dirty open entry is disabled; book export disabled on a dirty entry; attach/detach one PATCH; clear book confirm count; bulk enable partial failure + local update + one reload; bulk delete absent; no rename existing; card lorebook tab uses the card store; 3-level compact Back with guard; 500 entries |
| `library/search.test.tsx` | one workspace search; no `library-search`/`own-search`; filter chips, sort, count; selection hidden notice |

### 11.4 Guided (Phase 4)

| File | Cases |
|---|---|
| `guided/split.test.tsx` | two panes >=760; stacked <760; floating window chrome + stepper; window footer Back/Next/Finish/Cancel; Next disabled until the step has an accepted result; Finish disabled without an accepted result; character is single-step; Finish inserts accepted results into the host draft and marks changes; host footer is the only Save; markers clear on host Save/Discard; request log survives window close; host save clears inserted markers but leaves running requests pending; `pending generations` and `unsaved changes` are distinct statuses; retry re-POSTs the frozen body, not the edited brief; greeting requires an accepted scenario; host draft name edited in the host; scenario name rejection keeps card; accept universe clears scenarios confirm; greeting replaces; no popout |
| `guided/engine.test.ts` | preview debounce + sequence; override diff/revert; fit warning gates Generate; greeting auto-preview with empty brief; source builders; name validation |
| `guided/compact.test.tsx` | width branch at 759/760/1100; footer `View requests (N)` on compact; long connection name truncates; no fixed header min-widths; footer labels at 400 |

### 11.5 Lit guards (must stay green, no Lit edits)

`settings-connections.test.ts`, `regex-rules-editor.test.ts`, `promptbook-library.test.ts`, `universe-editor.test.ts`, `character-editor.test.ts`, `guided-wizard.test.ts`, `guided-step-base.test.ts`, `guided-drafts.test.ts`, `ui-virtual-list.test.ts`, `ui-pick-panel.test.ts`.

---

## 12. Phases

**Status (2026-12-13):** phases 1-4 landed and verified; phase 5 landed with `ui-integration-remediation` R3.3, which added `library/search.test.tsx` and the consolidated edge matrix (G-14/G-15) and upgraded the kitchen-sink fixtures to the real lorebook workspace and guided window body. Gate results and the width matrix: 17.6.

### Phase 1 - Channels, bulk runner, guided store, tab rows

**Files.** `webui/app-react/src/collections/{keys.ts, channels.ts, bulk.ts, types.ts}`; `src/guided/{store.ts, types.ts}`; `src/settings/tab-map.ts` (four rows); tests `{keys, channels, bulk, guided-store, tab-map}.test.*`.

**Invariants.**
- One channel per server write; `token:""` never renders conflict UI.
- Bulk is serial, capped, partial-failure-reported.
- Guided store has no mount/unmount clear; `discard` and save success are the only clears.
- No UI and no Lit change.

**Exit:** unit tests green; `webui/app-react` typecheck green after P2 scaffolding.

### Phase 2 - Settings collections

**Files.** `src/settings/collections/connections/{collection.tsx, navigator.tsx, panel.tsx, rows.ts, editor-secret.tsx, editor-api.tsx, editor-connection.tsx, cache-grouping.ts, defaults-popover.tsx}`; `.../quick-replies/{collection.tsx, rows.ts, editor.tsx, commands.ts}`; `.../regex/{collection.tsx, rows.ts, editor.tsx, rule-form.tsx, import-export.ts}`; `.../users/{collection.tsx, rows.ts, editor.tsx, create-dialog.tsx, commands.ts}`; `src/settings/pages/settings-collection-page.tsx`; tests.

**Invariants.**
- Four pages, each one workspace, one ActionRegion, no page-level width.
- Connections shows three navigator panels at desktop and one section at compact; never three editors.
- Quick replies and regex virtualize at >50 and never grow the page.
- Regex is per-rule; selection switch guards; bulk actions are per-entry commands.
- Users has a role draft and the standard footer; password/invite are commands; no bulk.
- Reorder uses the existing endpoint; bulk delete is serial and capped.

**Exit:** 0/1/50/500 fixtures for quick replies and regex; action-region assertion; Lit suite unchanged.

### Phase 3 - Libraries and lorebook

**Files.** `src/library/shared/{library-workspace.tsx, library-footer.tsx, section-tabs.tsx}`; `src/library/collections/{universes,characters,promptbook}/{collection.tsx, rows.ts, editor.tsx, sections/*}`; `src/library/lorebook/{workspace.tsx, books-pane.tsx, entries-pane.tsx, entry-editor.tsx, attachments.tsx}`; `src/library/pages/library-page.tsx`; `LibraryKind` in `src/router.ts` gains `lorebook`; tests.

**Invariants.**
- One footer per library; no wrapper bar; one title.
- Section tabs one level; Form/JSON is a segmented control.
- Create mode guard; no remount on save; draft-owned fields.
- Lorebook 3 panes, one footer, 3-level compact.
- Promptbook remote reload never clobbers the draft.

**Exit:** double-bar and double-heading tests; create guard; conflict; compact matrix; 500-entry lorebook.

### Phase 4 - Guided split

**Files.** `src/guided/{guided-window.tsx, split-layout.tsx, inputs-pane.tsx, request-log.tsx, request-card.tsx}`; `src/guided/kinds/{universe,character,scenario,greeting}.tsx`; `src/guided/engine/{preview.ts, sources.ts, validate.ts, prompt.ts}`; `src/guided/merge.ts` (host draft setters + change markers); tests.

**Invariants.**
- Guided is a floating P2 window with a stepper; no route, tab-map row, popout, or separate draft.
- Both panes at >=760; stacked below; no fixed min-widths; no overlap 760-1100.
- Window footer is Back/Next/Finish/Cancel; Finish inserts into the host draft and marks changes; the host footer is the only filled primary.
- Guided never writes the server; the host save does.
- Character is a single-step kind; universe/scenario/greeting reuse the stepper.

**Exit:** window/stepper tests; step dependency; Finish disabled without an accepted result; host save failure; request-store survival; marker clearing.

### Phase 5 - States, edges, verification, docs

**Files.** `src/dev/kitchen-sink.tsx` (collection fixtures: 0/1/50/500; lorebook 3-pane; guided at 759/760/1100); edge tests; `docs/subsystems/ui.md` owner rows and invariants.

**Edge list:** save during switch; delete while dirty; conflict while dirty; token mismatch after idle external write; null token; two writes in one second (the `updatedAt` token must still reject the second); parent dirty + child command; child command then parent Save (no 409); 404 at Save (no resurrect); identity prefix display and same-day/different-day duplicate per entity; promptbook remote reload; regex 500 rules; quick-reply 500 rows; lorebook 500 entries; bulk partial failure; bulk includes the open dirty row; cap refusal; secret in use 409; users last-admin/self; create an existing key (server result); embedded character tabs (one tablist); guided window close/reopen; host save while a request runs; guided insert markers; guided reload loss; 760/761/1099/1100/320; host transfer with a dirty entity draft.

---

## 13. Verification commands

**React gates (after P2 adds the scripts and `app-react`):**

```powershell
cd webui
cmd /c npm run build:react
cmd /c npx tsc -p app-react --noEmit
cmd /c npm run test:react -- collections settings library guided
# manual width matrix: start the React dev server command defined in P2
```

**Lit guard (today; must stay green):**

```powershell
cd webui
cmd /c npm test -- src/components/settings/settings-connections.test.ts src/components/settings/regex-rules-editor.test.ts src/components/library/promptbook-library.test.ts src/components/library/universe-editor.test.ts src/components/library/character-editor.test.ts src/components/library/guided-wizard.test.ts src/components/library/guided-step-base.test.ts src/state/guided-drafts.test.ts src/components/ui/ui-virtual-list.test.ts src/components/ui/ui-pick-panel.test.ts
cmd /c npx tsc --noEmit
cmd /c npm run build
```

**A-12 server phase (separate authorization):**

```powershell
cd server
$env:Path = "C:\Program Files\Go\bin;" + $env:Path
go test ./src/httpapi/... ./src/quickreplies/... ./src/lorebook/... ./src/api/... ./src/universe/... ./src/character/... ./src/promptbook/...
go build ./...; go vet ./...
```

**Manual width matrix:** 1920, 1440, 1280, 1100, 1099, 960, 900, 768, 761, 760, 759, 480, 320; dark/light/contrast; 200% zoom. Record in the review thread.

---

## 14. Risks

| Risk | Mitigation |
|---|---|
| Composite Connections navigator deviates from the base's single-list contract | Declared specialization: three panels, each one scroll owner, fixed panel heights; detail/footer/guard are the base; compact uses one section Select. Test at 760/761 and at a 380px column |
| Users role draft has no token (last-write-wins) | One field; server rules authoritative; 404/409 inline + reload; no fake conflict UI |
| Child writes invalidate the parent token | Adopt the child's returned/re-read token as same-surface reconciliation; test child command then parent Save |
| A 404 at Save recreates a deleted card | Hard error; draft stays; only an explicit user action may Save as new; test |
| Embedded character tabs reintroduce a second strip | Segmented/accordion inside the Characters tab; assert one tablist in the universe editor |
| Create collision silently upserts | Server-owned; P4B surfaces the response and reloads/selects the returned entity; no client collision policy; target policy recorded in 15.1 |
| Browser builds an identity prefix | Server-only `identity.Prefix`/`Allocate`; browser strips for display; test raw name in, canonical name back |
| Bulk includes the open dirty row | Run the guard on bulk entry; disable the action until Save/Discard |
| Guided merge leaves a stale change marker | Markers derive from the host draft baseline; clear on host Save/Discard; request store resets on host save |
| `library:lorebook` surface id is P1-owned | Treat as a dependency: if rejected, host the same workspace in the P5 lorebook window; content contracts unchanged |
| A surface reintroduces a bespoke footer or omits Save | One `ActionRegion` per surface test; opt-out only with a declared reason; Users and Connections included; guided uses the host footer |
| Sequential bulk creates partial states and request storms | Serial, cap 100, progress, per-row results, retry-failed, no silent completion |
| Regex per-rule save merges into the set | Writer replaces only the edited rule in the latest loaded set; a concurrent edit to another rule can 409; test merge and conflict |
| Regex row switch assumes auto-save | Per-rule draft + guard; explicit Save; dirty dot; no autosave anywhere in the family |
| Lorebook 3-level compact Back loses context | Preserve book/entry selection and scroll; guard only when the editor draft is dirty |
| Lorebook bulk enable is slow at 100 rows | Progress + cancel; per-row idempotent |
| Guided requests lost on reload | Stated in the log; session-only by decision; no fake restore |
| Guided close during a running request confuses status | Requests continue in the store; the log shows status on reopen; closing is not a cancel |
| A row `updatedAt` bumps on an unrelated field write | Entity tokens are per record; only regex/profile needs scoped reconciliation; the 409 carries the current row. P4A 4.10 owns the scoped compare |
| Secret conflict is undetectable | Excluded by design (write-only); the form is small and write-only; list reload is the reconciliation |
| Character lore adapters drop `score_match.enabled`, `vector`, `compressed*` | Do not unify the card lorebook with the book workspace; keep the existing adapters in P4B |
| Child commands (character CRUD/gallery) under a dirty card | Merge server responses into the draft; disable parent Save during a child request; duplicate/export disabled while dirty |
| Universe two tab strips persist | Form/JSON becomes a segmented control; test asserts exactly one tablist in the universe editor |
| Promptbook remote reload clobbers the form | Editor reads the draft, not the entity; test with a remote change while dirty |
| `pick-panel`/`virtual-list` behavior lost in the React port | Keep `pickVisible` semantics, fixed heights, overscan 6, resetKey, inert selection; port the test matrix |
| `webui/app-react` does not exist | Phase 1 starts only after P2 scaffolding and P4A Phase 1/3; no file in this plan is created before that |
| Lit regression | No Lit edits; the Lit suite is a guard, not a migration target |

---

## 15. Stop for review

**Resolved in review:** the narrow A-12 `updatedAt` token (the earlier content-hash proposal is withdrawn); Users standard footer + role draft; Connections composite navigator; guided as a floating window with a stepper (generation) whose Finish inserts results into the host draft with the generic change markers; regex is per-rule (no group save); lorebook `enabled` is owned by the host draft store (Zustand); creation collisions are server-owned (hard error/allocation); child/same-surface token adoption; 404 at Save is a hard error.

Remaining decisions:

1. **A-12 token shape.** LOCKED: the narrow `updatedAt` contract (profile `user`; `api`; `connection`; `quick_reply`; `lorebook_book`; `lorebook_entry`; plus the universe/character/promptbook envelope). Secrets, users/account, and all other entities are excluded. Content hashes are not used.
2. **Connections mapping.** Accepted: composite navigator (Secrets + APIs + Connections) with cache grouping, per the mockup (C-04).
3. **Quick-reply bulk delete.** Accepted: serial client DELETEs, cap 100. Fallback: `POST /quickreplies/bulk-delete` in a later server phase.
4. **Lorebook book-entry bulk delete.** Accepted: defer; per-row delete + Clear book. Fallback: `POST /lorebook/entries/bulk-delete` (a later server candidate).
5. **Users footer.** Accepted: standard footer + one-field role draft (C-08); password/invite remain commands.
6. **Promptbook per-field reset.** Accepted: defer; whole-entry reset today. Fallback: add `preset` values to `promptbookView` (a later server candidate).
7. **Guided persistence.** Accepted: request inputs/results survive window close/reopen; session-only, not a page reload.
8. **Regex model.** Accepted: per-rule entries, no group save; selection switch guards; bulk is per-entry commands.

### 15.1 Open dependencies (not design questions)

- **`library:lorebook` route.** P1 owns the route entry; P4B owns the content. If P1 will not add the route, host the same workspace in the P5 lorebook window; the contract is unchanged.
- **Create collision policy is a separate server pass.** P4B uses the existing create/update routes and adds none. The target (create hard-errors; imports may keep a source code or allocate a slot under the import version rules) and the current gaps (lorebook book allocates a slot; promptbook/quick replies/secrets upsert; APIs allow duplicate names; connections return 500) are recorded for that pass. The UI surfaces the server result and cannot enforce the hard error alone.
- **`Account.updated_at`.** The account `users` row is not in the A-12 writer list; the role draft is last-write-wins by decision. Revisit only if a later change widens the contract.
- **`webui/app-react`.** Phase 1 starts only after P2 scaffolding and P4A Phases 1 and 3.

---

## 16. Next session

**P5 (remaining surfaces)** reads 5.5-5.6 of this page for the lorebook chat window host, the guided window host, and the users row, and P4A 4.4 for host transfer. **P6 consumes** this page's collection contracts and verifies parity for the removed wrapper bars, the guided window retirement, and the Lit cutover; it does not patch the save model or the tab map.

**Planning only.** No React file, Lit file, server schema, or migration is authorized by this page. Phase 1 starts after P2 scaffolding and P4A Phases 1 and 3 are approved; A-12 is a separate server phase.

---

## 17. Implementation record (P4B, 2026-12-13)

### 17.1 A-12 route contract as shipped

This replaces 7.1's "today" column. Profile schema stays at v22 (no v23); tokens ride the existing columns.

| Entity | Read token field | Conditional write (`expected_updated_at`) | 409 `current` |
|---|---|---|---|
| profile `user` | `updated_at` | `PUT`/`PATCH /user` | `Profile` |
| `api` | `updated_at` | `PATCH /apis/{id}` | `API` |
| `connection` | `updated_at` | `PATCH /connections/{id}` | `Connection` |
| `quick_reply` | `updated_at_token` | `PUT /quickreplies/{name}` | `QuickReply` |
| `lorebook_book` | `updated_at_token` | `PUT /lorebook` (user books) | `BookDetail` |
| `lorebook_entry` | `updated_at_token` | `PUT /lorebook/entry` | `entryResource` |
| `universe` | `updated_at` (envelope) | `PUT /universes/{name}` | `Universe` |
| `character` | `updated_at` (integer revision) | `PATCH /characters/{id}` | `Character` |
| `promptbook` | `updated_at` (integer revision) | `PUT /promptbook/{name}` | `Entry` |
| secrets, account/users, chat attachments, lorebook book metadata + import, all deletes | none | unconditional | - |

- 409 body is `{"error":"<entity> updated elsewhere","code":"conflict","current":<detail DTO>}`. `editor/conflict.tsx` reads `code`, `current`, and `current.updatedAt ?? current.updated_at`; `api/http.ts` `ApiError.current` carries the body's `current`.
- Character and promptbook reuse the existing `updated_at` INTEGER as an integer revision (`max(unix_now, previous+1)`) because no v23 column is authorized. Under rapid writes the value is a revision, not an exact timestamp.
- The universe compare runs inside `universe.Manager.writeMu` against the card envelope, because the token is not a column and every card write already serializes on that mutex.
- Non-user lorebook homes (universe/chat) read `updated_at_token: ""`, so those books write unconditionally and render no conflict UI; their entries still carry the `lorebook` row token.
- Deletes take no token and a 404 is success (C-09).

### 17.2 Deviations accepted during implementation

| # | Deviation | Type | Reason | Remediation |
|---|---|---|---|---|
| D-P4B-1 | Test, Duplicate, Export, and whole-entry Reset render as detail-header row actions (`CollectionDetail.rowActions`) plus header overflow, not as an `ActionRegion` left-cluster extension (6.1 last bullet). | `contract-widening` | `ActionRegion` exposes no secondary-command slot and the P4B session forbids modifying it; one action region, one filled primary, and no second bar all still hold. | R3.2 adds the `secondary` slot (P4A A-20) and moves the four commands back into the region. Resolved by R3 |
| D-P4B-2 | `LibraryKind`, `library:lorebook`, and the `/library/<kind>` host live in `src/library/{kinds,surface,registry}.ts` + `src/library/pages/library-page.tsx`; `host/router.tsx` gains the kind gate, the route component, and `/library/` overlay/return-path parity with `/settings/`. | `prerequisite-substitution` | React had no `LibraryKind` and no library host: the route was an empty redirect stub and the plan's `src/router.ts LibraryKind` is the Lit type. | R1.1 seeds `src/surfaces`, R2.1/R2.2 move the kind authority into `host/url.ts`; the surface host stays |
| D-P4B-3 | The four collection settings rows render through `settings/collections/settings-collection-page.tsx`, a second settings host, with `EditorShell`'s footer track suppressed (`mode: "command"`, no destructive) so the **detail** footer is the one `ActionRegion`. | `contract-preserving` | `SettingsPageHost` owns the shell footer, but a collection needs the footer inside the detail pane so the bulk `ActionBar` replaces it (6, 6.1). `EditorShell` itself is unmodified. | None (permanent) |
| D-P4B-4 | The guided window mounts a P2 `WindowLayer` inside the library page host and registers its tab on first launch (`guided:<kind>:<hostEntityKey>`, window-only, one instance per host+kind). | `prerequisite-substitution` | `AppShell` mounts no master window layer yet (a P5/P2 seam); the window still floats over the host page and no P2 file changes. | R2.3/R2.4 mount one layer per document; R3.1 deletes the page-local layer, `INERT_TABS`, `closeDetachedWindows`, `inertGuidedChrome`, and the manual size. Resolved by R3 |
| D-P4B-5 | The request field is `expected_updated_at` (not the plan's `expectedUpdatedAt`), and character/promptbook tokens are integer revisions. | `contract-preserving` | Go house style plus the no-v23 constraint; the token stays opaque to the client. | None (permanent) |
| D-P4B-6 | The lorebook surface renders its own three-region workspace (`library/collections/lorebook/workspace.tsx`) over the base primitives (`COLLECTION_CONTAINER_BREAKPOINT`, `Splitter`, `useDebouncedQuery`, `VIRTUALIZE_THRESHOLD`/`VIRTUAL_OVERSCAN`, shared keys) instead of mounting `CollectionWorkspace`. | `contract-widening` | The base's two-level compact switch and single-scroll detail cannot express books -> entries -> editor with two sibling scroll owners without modifying `CollectionWorkspace`, which the P4B session forbade; 6.5 already declares the two-region detail as the only detail-contract deviation. | P6 parity verifies the three-level compact separately; a later session may mount the base once its detail slot supports two sibling regions |

### 17.3 Status

- A-12 route half: landed. `go build ./...`, `go vet ./...`, full `go test ./...`, and `docsgen -root .. -check` are green.
- React foundation: landed (`api/entities.ts`, `collections/{types,keys,identity,bulk,channels}`, `guided/{types,store,engine/*}`).
- Hosts, the five library surfaces, the four settings collections, and the guided split are landed: each section 12 phase 1-4 item exists under `webui/app-react/src/{collections,guided,settings/collections,library}`, every host surface renders exactly one `ActionRegion`, and all nine testable section 1 criteria are asserted.
- Component presence is not a signoff. Section 1's single-window-layer and document-global guidance criteria are unmet by D-P4B-4, section 12 phase 5 is unbuilt (no kitchen-sink collection fixtures, no `library/search.test.tsx`, no consolidated edge matrix), and D-P4B-2 moved the kind authority out of P1's grammar. Correction: [ui-integration-remediation.md](ui-integration-remediation.md) R0-R4.
- **Post-R0 landing (same day).** The fixture half of Phase 5 and the test-poll hardening landed after the line above was written: `dev/kitchen-sink-p4b.tsx` carries 0/1/50/500-row collections, 56/64/60 px rows (including the real connection row and cache header), a three-pane lorebook stage, and guided stages at 759/760/1100; 22 test files moved from bespoke fixed-attempt polls to `test/wait-for.ts` `waitUntil` after two load-induced flake runs. G-13 is superseded. `library/search.test.tsx` (G-14) and the consolidated edge matrix (G-15) landed with `ui-integration-remediation` R3.3 (`settings/collections/edge-matrix.test.tsx`); the same session made the collection counts selectable and mounted the real lorebook workspace and guided window body in place of the reduced stages.

### 17.6 P4B session verification record (final)

| Gate | Result |
|---|---|
| `npx tsc -p app-react/tsconfig.json --noEmit` | 0 |
| `npm run test:react` | 197 files / 1722 tests green, twice (144.9 s, 146.2 s) |
| `npm run build:react` | 0 (JS 1,527.89 kB / 467.16 kB gzip; CSS 297.43 kB / 44.59 kB gzip) |
| `go test ./src/storage/...` | ok (conditional-write and integer-revision tests included) |
| `go run ./cmd/docsgen -root .. -check` | `docs: up to date`, curated checks passed |
| `scripts/check-turnflow-ids.ps1 -RequireTs` | `ts=25` |
| `git status --porcelain webui/app` | empty |

#### 17.6.1 Width matrix (1920..320)

Recorded from the shipped predicates and container-query thresholds. happy-dom cannot compute layout, so every row is asserted structurally (predicate tests plus the `dev/kitchen-sink-p4b.tsx` stages), not by a browser screenshot pass.

| Container width | Collections (`@container ui-collection (width < 760px)`) | Guided (`guidedLayoutFor`) | Assertion |
|---|---|---|---|
| 1920 | split | wide | `width < 760` false; `guidedLayoutFor(1920) === "wide"` |
| 1440 | split | wide | same |
| 1280 | split | wide | same |
| 1100 | split | wide | `guidedLayoutFor(1100) === "wide"` (upper boundary) |
| 1099 | split | narrow | `guidedLayoutFor(1099) === "narrow"` |
| 960 | split | narrow | workspaces stay split; the 960 `page` bound is unrelated |
| 900 | split | narrow | kitchen-sink stage |
| 768 | split | narrow | split because the query is `< 760` |
| 761 | split | narrow | split one pixel above the switch |
| 760 | split | narrow | split at exactly 760; guided's stacked branch starts below 760 |
| 759 | compact | stacked | both switches flip |
| 480 | compact | stacked | list <-> detail; inputs above the request log |
| 320 | compact | stacked | window minimum 320x240; `min-width: 0` on every guided pane and card |

- Dark / light / contrast are token-driven (`design/theme-matrix.test.ts`, `layers.test.ts`) and unchanged by P4B; no real-browser 200% zoom pass was run in this session.
- Split rows also assert one scroll owner per pane and preserved selection/scroll on return; guided rows assert no fixed header `min-width`, no horizontal scroll, and the `View requests (N)` jump only in the stacked branch.

#### 17.6.2 Known limits carried forward

- `ActionRegion` has no secondary-command slot and no create label; row commands live in `CollectionDetail.rowActions`, create mode's primary reads `Save`, and a no-selection detail shows the host's disabled Save with `Add` in the body (R3.2).
- `CollectionRowAction` has no `disabled`; commands that must not run while dirty are omitted rather than rendered disabled.
- P4A's `selection.ts`/`CollectionList` key handling is two-segment, so regex and lorebook project composite keys onto a list key.
- `settingsSpotlightEntries` has no production caller yet, so the four collection rows appear in the nav but not in Spotlight.
- Invalid Form/JSON text blocks Save and shows an inline alert, but text that never parses stays outside the draft, so only the settings nav can leave it unguarded; parsed edits commit on keystroke and arm the guard.
- `docs/generated/*` is regenerated, never hand-edited.
