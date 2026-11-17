# Deferred Work

Stable IDs. Do not renumber existing entries; add new ones at the end. A trigger
is the condition that should make us pick the item up.

| ID | Area | Item | Why deferred | Trigger |
|---|---|---|---|---|
| D-001 | UI | Resolved in Phase 6: variable-height virtual scroller, pull windows, and history browser | — | n/a |
| D-002 | UI | Second-pass component splits (`settings-connections`, `party-manager`, `chat-settings`) | Phase 14 added shared `formStyles` and moved the chat State tab out, but `settings-connections` is still ~1200 lines; splitting it is pure import churn until a change touches it | A change touches one of them repeatedly or a test gap appears |
| D-003 | Server | Server-side LLMLingua-2 compressor fallback | Browser worker is the primary path; the Go package is a stub | Browser compression is unavailable in a target deployment |
| D-004 | Server | Native multimodal image provider | `NativeStub` is explicit; OpenAI-compatible images work today | A provider with a native image API is wired into the connection model |
| D-005 | Server | TTS pipeline | Placeholder package and priority slot only | A concrete TTS provider/transport is chosen |
| D-006 | Server/UI | Quick replies | Stub type only | The quick-reply UX and storage shape are decided |
| D-007 | Docs | Absorb remaining content from the archived architectural spec | Kept for historical context after `readme.md` became canonical | A section is still cited or needed for onboarding |
| D-008 | Tooling | Local `go test -race` on Windows | Requires CGO/toolchain; CI covers race on Linux | A Windows race investigation is needed or CGO becomes routine |
| D-009 | Tooling | Deeper frontend route extraction in `docsgen` | Current extractor reads `router.ts`/overlay kinds; component-internal routing is curated prose | Frontend routing grows beyond the URL/window model |
| D-010 | Tooling | Run `scripts/e2e` in CI | Browser/CDP dependency and time; local harness exists | CI runners can use a pinned browser image or Playwright is adopted |
| D-011 | Tooling | Coverage thresholds | No stable baseline yet; coverage is reported, not enforced | The suite has settled for a few phases |
| D-012 | UI | Physical component-directory reorganization (`chat/`, `settings/`, `library/`, `ui/`) | High import churn, low functional value; deferred after logic extraction | A navigation/ownership problem justifies the move |
| D-013 | Server | Resolved in Phase 4: universe/lorebook validation errors now wrap `apperr.ErrValidation` and return 400 | — | n/a |
| D-014 | UI | Resolved in Phase 4: universe editor validates lorebook descriptions/probability before save | — | n/a |
| D-015 | Docs | Generate request/response schema docs from Go types | Route tables are generated but payloads are curated prose | API consumers need field-level reference |
| D-016 | Auth | Per-profile public folder for cross-sharing | System-wide `data/shared/` is the current mechanism | Users need a personal public drop area |
| D-017 | Auth | Resolved in Phase 7: invitation tokens and acceptance flow | — | n/a |
| D-018 | Auth | Resolved in Phase 7: self-service password change and session management | — | n/a |
| D-019 | Sharing | Resolved in Phase 17: `mode=copy` suffixes names for characters, promptbooks, lorebooks, universes, and bundles | — | n/a |
| D-020 | Ops | Full backup/restore UI | CLI backup/check exists | Non-technical operators need a UI |
| D-021 | UI | Streaming debug window and last-payload history tab | The whole Debug screen now pops out; live stream/payload capture needs a bounded debug log | Debugging a live stream from a separate window becomes a frequent workflow |
| D-022 | UI | Resolved in Phase 10: inline greeting editing moved to the last-reply greeting draft and committed turns | — | n/a |
| D-023 | Server/UI | Resolved in Phase 11: target-aware regeneration by turn ID, including universe reactions to party members/groups and grouped party members individually | — | n/a |
| D-024 | UI/Routing | Resolved in Phase 14: settings child windows are deep-linkable (`?window=settings&tab=<tab>`) | — | n/a |
| D-025 | UI | Full menu accessibility and responsive overflow (roving tabindex, typeahead, focus rings, “More ▾” overflow) | Current menus support click/hover/arrows/Escape/focus restore but not complete WAI-ARIA menubar semantics | A keyboard or small-viewport audit, or toolbar items no longer fit one line |
| D-026 | UI | App-wide command bus and keyboard-shortcut registry | Menu commands are typed and centralized, but app events are still individual CustomEvents | A command palette or global keyboard shortcuts are added |
| D-027 | Tooling | E2E menu-interaction helper library | Menu paths use stable `data-menu-id` hooks but still traverse shadow roots inline | Shadow-DOM selector churn recurs or menu E2E coverage grows |
| D-028 | UI | Extract `MenuController` from `AppMenu` | The open-path/hover-timer state machine is small and only one menu surface exists | A second menu surface (context menu or command palette) reuses the behavior |
| D-029 | Server | LLM-written chat state notes (scene tracker, dice, inventory writes) | Phase 14 shipped the entries, placement, toggle, and manual editor; `StateEntry` has no writer yet | A tracker feature needs the model to update notes between turns |
| D-030 | Server | State notes move from the `universe_settings` JSON blob to a chat table | One JSON array is enough for manual notes and keeps the sparse-override path simple | Entries need per-row updates, queries, or grow past the 64-entry cap |
| D-031 | Server | Retrieval / volatile history pull (BM25 + vectors + RRF) and websearch | The lorebook scorer is boolean-only today and lives inside `lorebooks` | Long-chat recall or web research is scheduled; extract the scorer into a shared `textmatch` package first |
| D-032 | Server | Server-side compressor architecture decision (CGO ONNX vs sidecar vs pure-Go extractive) | D-003 still forbids CGO by the build decision; the `scroll` compressor seams are wired but never called | A headless/multi-client deployment needs compression without an open browser tab |
| D-033 | Server | Resolved in Phase 15: lorebook routes split into `/lorebooks` (listing), `/lorebook` (whole book), `/lorebook/entry` (single entry) | — | n/a |
| D-034 | UI | Resolved in Phase 15: missing-connection guide dialog with a hand-off to Settings → Connections / Chat Settings | — | n/a |
| D-035 | Server/UI | Resolved in Phase 15: `image_style` moved from the universe card to the active scenario | — | n/a |
| D-036 | Server/UI | Resolved in Phase 17: character `image_style` removed (style scopes are profile → scenario → connection → chat) | — | n/a |
| D-037 | Server | Machine-readable "missing connection" error codes so server-originated failures (auto image, party turns) can open the connection guide | Those failures need first-class UI handling instead of a toast |
| D-038 | Sharing | Chat sharing as a bundle (`chat_<Name>.tar.zst`: turns, cast, images, lorebook, state) | Chat bundles need the branching data model and are less important than universe/character sharing; the container is ready | Users want to share a story externally or move it between profiles |
| D-039 | Server/UI | Configurable final-message role for universe payloads | The final instruction block is hard-coded to `user` for provider compatibility (`chat/universe_prompt.go`) | A provider/template needs the instruction as `system`, or the setting becomes user-visible |
| D-040 | Server | Character-sheet static + transient blocks with lorebook-style triggers | The party reaction tail injects the consolidated `# Party` rendering for now; the injected subset and dedupe against the static cast are undefined | Character sheets grow beyond description or prompts need conditional per-character references |
| D-041 | Server/UI | Toggle volatile state notes in universe party reactions | They ride in the rebuilt tail today; the toggle is not exposed | Reactions need leaner payloads or state notes start conflicting with party instructions |
| D-042 | Server | Budget the synthetic universe-response tail against `max_window` | The Scroll allocation does not count the injected character info, drafts, or instructions added after the cached prefix | Long party reactions start exceeding the provider context or the tail needs a hard cap |
| D-043 | UI | Resolved: message formatting covers comments, headings, code (with copy), quotes, nested lists, aligned pipe tables, emphasis, dialogue/action colors (`--dialogue`/`--action` vars), and streaming-safe incremental parsing | — | n/a |
| D-044 | UI | Resolved: Chat Settings "reset toggles" clears the instruction/post-instruction/promptbook override maps back to universe defaults, with confirmation | — | n/a |
| D-045 | UI | Resolved: Chat Settings lists every profile promptbook entry with attach/remove (`promptbook_refs` patch) plus per-chat toggles for referenced entries | — | n/a |
| D-046 | UI | Resolved: Chat Settings pops out into a chat-pinned window (`?window=chat-settings&chat=<id>&tab=...`) with a standalone layout and a pop-out action in the overlay header | — | n/a |
| D-047 | UI | Draggable width splitters between the party rail, history, and activity rail (the prompt-bar height splitter already exists) | Fixed rail widths are enough while the layout settles; adding splitters needs persisted per-profile widths and a drag affordance | The three-column layout needs per-user sizing or a rail becomes too narrow/wide for a workflow |
| D-048 | UI | General configuration and advanced CSS override (font size, line height, spacing, colors) stored in `user.config.ui` and applied as CSS variables | The theme is a single dark palette; adding a settings surface and variable plumbing before users ask risks designing the wrong knobs | Readability or theme requests become common, or a deployment needs larger text/high-contrast defaults |
