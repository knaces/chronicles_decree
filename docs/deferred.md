# Deferred Work

Stable IDs. Do not renumber existing entries; add new ones at the end. A trigger
is the condition that should make us pick the item up.

| ID | Area | Item | Why deferred | Trigger |
|---|---|---|---|---|
| D-001 | UI | True variable-height virtualization for chat history | Message heights, images, and actions make row measurement risky; the 120-turn window plus load-older bounds the DOM today | A chat routinely exceeds ~1,000 turns or windowing becomes a UX complaint |
| D-002 | UI | Second-pass component splits (`settings-connections`, `party-manager`, `chat-settings`) | Phase 2 focused on shell/universe structure; these are still large but self-contained | A change touches one of them repeatedly or a test gap appears |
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
| D-013 | Server | Map universe/lorebook validation errors to 400 instead of 500 | Observed during Phase 2 smoke (blank lorebook description returned `internal error`) | An API consumer needs the validation detail or error mapping is audited |
| D-014 | UI | Validate blank lorebook descriptions before saving a universe | The editor allows adding a blank entry; the server rejects it on save | Entry creation becomes a common flow or users report opaque save failures |
| D-015 | Docs | Generate request/response schema docs from Go types | Route tables are generated but payloads are curated prose | API consumers need field-level reference |
