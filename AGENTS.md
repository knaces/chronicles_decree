# AGENTS.md — Chronicles Decree

Chronicles Decree ("ScrollCache Engine") is an LLM roleplay/chat platform: a Go backend that also HTTP-serves the web frontend, with SQLite storage.

**Status: design-stage repo.** The only real file is the architecture spec — there is no code, no `go.mod`, no package manifest, no CI, and no build/test/lint tooling. Do not invent commands (`go test`, `npm test`, etc.); verify tooling exists first, and update this file when real tooling lands.

## Source of truth

`docs/🧠 Chronicles Decree_ Architectural Specification.txt` is the authoritative spec. It is plain text. To read it on this machine:

Read it before making any architectural decision; keep detailed design notes there, not here.

## Directory intent (only `docs/` has content today)

- `server/` — Go backend; one binary serves both the API and the frontend.
- `templates/` — default templates (universe, characters, etc).
- `builds/` — build outputs (nothing yet).
- `docs/` — specs.

## Architecture facts to respect (from the spec)

- **Backend:** Go stdlib `net/http` + `http.ServeMux` (no heavy framework). REST for control, **SSE** for streaming. SSE requires graceful cancellation/interruption and a replay buffer (track event IDs; in-memory ring buffer, ~last 50 events) so clients catch up after drops.
- **Storage:** SQLite in **WAL mode**, two isolated tiers:
  - `App_Core.db` — global prefs, API keys/secrets, plugin state.
  - `Chat_[ID].db` per chat — settings, chat log, lorebook, party. Per-chat DB isolation is intentional.
- **The "Scroll" (core concept):** a sliding context window targeting **24k–40k tokens**, deliberately *not* rebuilt every turn (prompt-cache friendly). Rebuild trigger:
  `if (newSession || currentContextTokens >= MaxWindow || scrollTurns >= RB) { executeCWPayloadRebuild() }`
  "New session" = same `chat_sid` with activity within 5 minutes (incl. keepalive).
- **Payload block order matters for KV-caching — do not reorder:**
  1. Static block (100% cached): core rules, system overrides, system instructions, scenario, chat defines, baked lorebook references.
  2. Scroll block (mostly cached + new appends): baked history → summary head → LLMLingua-2 compressed middle → base verbatim window → new appends/user message.
  3. Volatile block (not cached): dynamic notes, **latest 4 turns verbatim**, post instructions.

  Fill priority on rebuild: verbatim tail first, then compressed turns, then `<preplan>` summaries.
- **Compression pipeline:** LLMLingua-2 runs async in the background (~33% token footprint); compressed strings are stored in a DB column so no active compression happens at prompt time.
- **`<preplan>` blocks:** front-loaded chain-of-thought state tracking (telegraphic LOC/ACTORS/CHANGES/CLOCK, under 30 words); system extracts them as old-history summaries.
- **Frontend (planned):** Lit web components; cross-tab/floating-window sync via **BroadcastChannel** with explicit event schema (`{ type: 'CHAT_UPDATE', id, payload }`) plus REST ID verification; image generation is decoupled from text streaming and uses fixed-size placeholder cards to avoid layout reflow.