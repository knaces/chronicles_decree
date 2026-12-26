# Backlog and open decisions (authoritative index)

**Purpose:** single owner for open issues, unscheduled backlog, and deferred decisions. Design pages own current behavior; this page owns what is not built yet. Keep only forward-looking state; no dropped/retracted history. Everything listed or deferred here is approved: build it when it fits technically, without waiting to be asked, unless the item says it waits on the user. Next-step recommendations must consider this page, not only [PLAN.md](PLAN.md) `Active`.

## Open issues (not yet built)

| Issue | Notes | State |
|---|---|---|
| Browser compression residuals (C1-C3 landed) | Engine registry/arbitration (C1), browser ONNX runtime (C2), and wiring/claim/status/config (C3) are landed and verified; see `docs/archive/plans/browser-compression*.md`. Remaining open: (1) one manual real-browser reload cache-survival confirmation (headless Chromium `Cache.put` env failure only) -- if it fails, open an OPFS-backed model store issue; (2) fp16/WebGPU path blocked until an ORT >= 1.30 webgpu build is bundled (q8 always WASM per EP policy); (3) browser model cache eviction policy unspecified. | Residuals open |
| General review follow-ups | Account transition fencing (multi-user only) and the partly checked [RP verification targets](../reviews/2026-12-21-review-triage.md#rp-verification-targets-unverified-not-confirmed-defects). | Unscheduled |
| Nuxt UI vendor reuse | Built ([S1-S8](ui-vendor-layout.md)); only the manual visual checks of S7c and S8 are left. | Visual checks open |

## Backlog (unscheduled)

| Item | Area / notes |
|---|---|
| Shared label-help copy system | Unified label-help tooltips/copy across editors and settings; unscheduled. Current UI uses per-field inline help + vendor tooltips + tour/shortcut help. |
| Live debug activity terminal | Live client activity log/debug terminal; unscheduled. Current Debug surface covers toggles, sync/health summary, and diagnostics links only. |
| Panel-local free arrangement on side panels | Blank side panels can host freely arranged surfaces on top of them (panel-local window-style placement/z-order); unscheduled. |
| Nuxt UI trailing seams (R9) + deep-dives | Action-type allowlist tightening (client `ActionRequest` vs server allowlist; contract-coordinated) + 3 unstarted deep-dives (card extension authoring, prompt-cache keepalive UI fit, selection-delete semantics). |
| Vectors, lore by meaning, web search (D-119/D-031) | Designed: [retrieval.md](retrieval.md). Vectors are a low-priority option: the user expects little from them. |
| Guided research follow-ups | Lorebook steps search the web and read pages ([guided](../../server/docs/guided.md#research-lorebook-lore-entry)). Not tried with a real OpenRouter or NanoGPT account. Not built: a search service the user configures (for local models), research for universe and character steps (`KindSpec.Research`), a separate page reader for wikis that refuse automated readers. |
| State and choices follow-ups | Built: [choices](../../server/docs/choices.md), the State panel, and stored state in post instructions ([extensions](../../server/docs/extensions.md)). Open: editing records by hand in the State panel, a form in the universe editor for a card's storage and regex rules (Advanced JSON today; fields in [card-format](../../server/docs/card-format.md)), choices for scenario greetings. Not tried with a real model. Planned: standard HTML components that choices and state displays share, so a card can show richer controls without its own code; no design yet. |
| Asked party replies follow-ups | Reply now is built ([party](../../server/docs/party.md#model)). Not built: (1) swipe and regenerate for a single party member's reply on the last turn, where today only the whole party block can be regenerated; (2) regenerating the turn must not drop a reply the user asked for from a muted member: today it deletes the asked replies with the rest of the turn and selects members again by their switches. |
| Reading preferences | Text size and line spacing of messages, per browser. |
| Provider ecosystem | Optional tool-calling adapter; tool capability metadata. |
| Entity CRUD affordances | Entity reset. Backup download not offered. |
| Outbox full-CRUD coverage (deferred decision) | Optional result-wait contract for records/library/settings/media mutations; currently blueprint narrowed to actual split. |
| Sidecar device choice | Low priority: the sidecar runs the int8 models on the CPU. GPU inference needs other model builds (fp16) and per-platform runtimes, one of which needs an npm install script that setup does not run. |
| Speech follow-ups (D-005) | Reading aloud is built on both sides ([speech](../../server/docs/speech.md), [functional spec](../../ui/nuxtui/docs/functional-spec.md)). So are picking a voice from the provider's list, hearing it, and a connection Test that makes sound. Without a speech connection the browser's own voices read. Not tried with a real voice service; browser voices were tried with Chromium on Windows only. Dictation in the composer uses the browser's recognition; not tried with a real microphone. |
| Stored-request capture/replay (D-083) | Raw-body replay seam + bounded capture store; optional/deferred. |
| UI data layer: gallery mirroring | Entity gallery media is read per window. No event reports a gallery change, so a mirror adds a record kind and keeps the same loading, error and re-read code; worth it once the server announces gallery changes. |
| Release tag/publish | Pre-releases only, alpha or beta by condition, and none before it is agreed with the user. 1.0 waits until the user has tested it fully and says so. |
| UI test stability (nuxtui) | `src/views/__tests__/PopoutView.media.test.ts` self-dialog `waitFor([data-media-*])` timeout widened to 5s (lazy module import); watch for repeat under CI load. Presence smoke case: chat-open pin-to-bottom can report a scroll intent that consumes the 10s presence leading edge, so the pointer report lands as the +10s trailing flush; poll widened to 16s; watch for repeat. |

## ID notes

- D-170: compression ownership split; C1-C3 landed (residuals in the open-issues row above); sidecar residency is described in [companion.md](../../server/docs/companion.md).
