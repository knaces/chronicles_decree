# Backlog and open decisions (authoritative index)

**Purpose:** single owner for open issues, unscheduled backlog, and deferred decisions. Design pages own current behavior; this page owns what is not built yet. Keep only forward-looking state; no dropped/retracted history. Everything listed or deferred here is approved: build it when it fits technically, without waiting to be asked, unless the item says it waits on the user. Next-step recommendations must consider this page, not only [PLAN.md](PLAN.md) `Active`.

## Open issues (not yet built)

| Issue | Notes | State |
|---|---|---|
| Browser compression residuals | Built ([compression](../../ui/nuxtui/docs/compression.md)). Open: (1) one manual real-browser reload cache-survival confirmation (headless Chromium `Cache.put` env failure only) -- if it fails, open an OPFS-backed model store issue; (2) fp16/WebGPU path blocked until an ORT >= 1.30 webgpu build is bundled (q8 always WASM per EP policy); (3) browser model cache eviction policy unspecified. | Residuals open |
| Account switch (multi-user only) | A request or outbox entry already under way can outlive a sign-out or account switch. A session generation should cover sending, aborting and late writes (`ui/nuxtui/src/sync/worker.ts`, `rpc-methods.ts`, `outbox.ts`). | Unscheduled |
| Roleplay checks (no known defect) | Not fully checked: lore and prompt text match between a rebuild and an append; full provider requests for scene, party, universe and image calls; cache continuity across branch, edit, move, regenerate, continue, greeting or scenario switch and model change; no repeated side effects of generated commands on replay, resume or cancel; repeated party actions in one turn. Tests cover part of these. | Unscheduled |
| UI not yet checked by eye | Auth and error pages; 320px and 200% zoom outside the chat; lightbox arrows with several variants, pan and zoom reset; toast at the end of a job; guided generate, accept and cancel with live requests; job badges in Activity; unsaved-draft guard of Chat Settings; import result rows; Add/Move in a compact panel; gallery skeleton; vertical centering of compact setting rows. Seen but not fixed: a field in its error state points `aria-describedby` at a help id that is gone (vendor); the Connections toolbar squeezes Search and Cache near 359px; lorebook entry titles are cut short at 1219px. | Open |

## Backlog (unscheduled)

| Item | Area / notes |
|---|---|
| Shared label-help copy system | Unified label-help tooltips/copy across editors and settings; unscheduled. Current UI uses per-field inline help + vendor tooltips + tour/shortcut help. |
| Live debug activity terminal | Live client activity log/debug terminal; unscheduled. Current Debug surface covers toggles, sync/health summary, and diagnostics links only. |
| Action types and open studies | Action-type allowlist tightening (client `ActionRequest` vs server allowlist; contract-coordinated) + 3 unstarted deep-dives (card extension authoring, prompt-cache keepalive UI fit, selection-delete semantics). |
| Vectors, lore by meaning, web search | Designed: [retrieval.md](retrieval.md). Vectors are a low-priority option: the user expects little from them. |
| Guided research follow-ups | Lorebook steps search the web and read pages ([guided](../../server/docs/guided.md#research-lorebook-lore-entry)). Not tried with a real OpenRouter or NanoGPT account. Not built: a search service the user configures (for local models), research for universe and character steps (`KindSpec.Research`), a separate page reader for wikis that refuse automated readers. |
| Scanned PDF follow-ups | Scanned pages go as PDF files to connections that take them ([guided](../../server/docs/guided.md#documents-lorebook)). Not tried with a real provider account. Not built: sending pictures of the pages to models that only read pictures. | Open |
| State and choices follow-ups | Built: [choices](../../server/docs/choices.md), the State panel, stored state in post instructions ([extensions](../../server/docs/extensions.md)), and forms in the universe editor for regex rules, storage and displays. Open: choices for scenario greetings. Not tried with a real model. A card's own layout is built ([card-layout](../../server/docs/card-layout.md)); choices could use the same tags. |
| UI choices for the user | Waits on the user: a permanent New chat button in the top bar (today the Chats page, palette and hotkey have it); one common width for the fields of the connection and API editors (minor). |
| Import from the page of a card site | Links to a card file work ([sources](../../server/docs/libraries-sharing.md#sources)). SillyTavern also takes page addresses of Chub, JannyAI, Pygmalion, AI Character Cards, RisuRealm and Perchance, each through that site's own interface (read in its `content-manager.js`, 2026-12-27). Each would need its own code here, breaks when the site changes, and needs a look at the site's terms first. |
| Card repository | The user's idea for later (2026-12-26): a place to browse shared cards and import them, in the style of chat.ai, unless a community makes one first. Not designed. Seven former default universes could be its first entries: Asymmetric Social Deduction, Chronicle Sim, Dual Layer Persona, Dungeon, Economy Transformation, Fracture Horizon, and Temporal Causality; `git show "cb60bcb8:server/defaults/universes/7L7_<name>.json"` still reads them. |
| SillyTavern group greetings | `group_only_greetings` become ordinary greetings, with a warning (`server/internal/sillytavern/map.go`). Decide whether a greeting can be limited to chats with a party. |
| Linux service file | `systemd-analyze verify` was never run on the installed unit. |
| Regex rules as a file | Rules can be edited and duplicated, not exported or imported on their own. |
| Reading preferences | Text size and line spacing of messages, per browser. |
| Provider ecosystem | Optional tool-calling adapter; tool capability metadata. |
| Entity CRUD affordances | Entity reset. Backup download not offered. |
| Outbox full-CRUD coverage (deferred decision) | Optional result-wait contract for records/library/settings/media mutations; currently blueprint narrowed to actual split. |
| Sidecar device choice | Low priority: the sidecar runs the int8 models on the CPU. GPU inference needs other model builds (fp16) and per-platform runtimes, one of which needs an npm install script that setup does not run. |
| Speech follow-ups | Reading aloud is built on both sides ([speech](../../server/docs/speech.md), [functional spec](../../ui/nuxtui/docs/functional-spec.md)). So are picking a voice from the provider's list, hearing it, and a connection Test that makes sound. Without a speech connection the browser's own voices read. Not tried with a real voice service; browser voices were tried with Chromium on Windows only. Dictation in the composer uses the browser's recognition; not tried with a real microphone. |
| Stored-request capture/replay | Raw-body replay seam + bounded capture store; optional/deferred. |
| Pictures of cards | Not built: a reference picture so a face stays the same (providers are being checked), scenario covers, cropping. Avatars load the full picture; small versions made by the server are worth it if long lists get slow. |
| UI data layer: gallery mirroring | Entity gallery media is read per window. No event reports a gallery change, so a mirror adds a record kind and keeps the same loading, error and re-read code; worth it once the server announces gallery changes. |
| Release tag/publish | Pre-releases only, alpha or beta by condition, and none before it is agreed with the user. 1.0 waits until the user has tested it fully and says so. |
| UI test stability (nuxtui) | `src/views/__tests__/PopoutView.media.test.ts` self-dialog `waitFor([data-media-*])` timeout widened to 5s (lazy module import); watch for repeat under CI load. Presence smoke case: chat-open pin-to-bottom can report a scroll intent that consumes the 10s presence leading edge, so the pointer report lands as the +10s trailing flush; poll widened to 16s; watch for repeat. |
