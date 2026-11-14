# Systems

Package graph and inventory: [generated/packages.md](generated/packages.md).
Database details: [database.md](database.md). Routing: [routing.md](routing.md).

## Shape

```
Lit UI (webui/app/src)
  → typed REST client + SSE
    → net/http ServeMux (server/src/httpapi)
      → managers (chat, universe, character, promptbook, user, lorebookmgr, api, secrets, image)
        → storage (SQLite, the only database/sql importer)
```

`readme.md` is canonical. Dependency direction is
`httpapi → managers → storage`; domain packages may depend on each other but
never on `httpapi` or `main`.

## Request lifecycle

1. The UI calls a typed client method.
2. `httpapi.Wrap` adds panic recovery, `X-Request-ID`, and request logging.
3. The handler parses/validates (`apperr.ErrValidation` → 400), calls a manager,
   and maps errors (404/409/408/504/500).
4. Managers take striped per-chat locks where needed, validate, and call
   storage.
5. Responses are JSON; streamed replies/jobs use SSE.

Write routes require `application/json`, cap bodies at 64 MB, reject trailing
JSON, and disallow unknown fields.

## Universes and characters

- Universes are folder-backed cards: `templates/universe/<Name>/universe.json`
  plus `characters/<key>.json` and assets.
- `universe.Manager` loads/validates cards, saves/copies/deletes folders, and
  verifies reloads. Names are globally unique.
- A card holds instructions, post-instructions, scenarios, promptbook refs,
  regex rules, image style, and an embedded lorebook map.
- Character sheets are global (`App_Core.character`); party membership is
  per-chat. Universe character cards are imported on demand and tracked by
  `(source, source_key)`.

## Prompt assembly

The Scroll is the context engine. Block order is cache-critical:

1. **Static:** card instructions → promptbook → scenario instruction → chat
   defines → party cast → baked lorebook references.
2. **Scroll:** summary head → compressed middle → verbatim base → new turns.
3. **Transient:** freshly triggered references, transient/probability lorebook
   entries.
4. **Volatile:** latest four turns, post instructions.

Static content is not rebuilt every turn. Chat mutations notify the Scroll;
lorebook edits append updated directives instead of forcing a rebuild unless a
baked entry is disabled/deleted.

## Lorebooks

- `lorebooks` is a pure engine: enabled → scope/window → turn type/cadence →
  keyword/BM25 → probability, with recursion and cycle guards.
- `lorebookmgr` exposes three public scopes: user books, universe card maps,
  and chat books.
- `ResolveChat` merges chat → universe → attached user books. Anchors are
  `[G#,R#]` (`G1` chat, `G2` universe, `G4` user; `G3` reserved).
- Static entries bake into the static block; new/transient/probability entries
  render in the scroll/transient blocks.

## Replies, jobs, and pools

- `POST /chats/{id}/reply` and `/regenerate` submit an in-memory job.
- Jobs are queued globally/per-chat with per-API/connection concurrency caps,
  target locks, and adaptive pools.
- A pool tracks memory, cooldown, success streaks, and network failures; 429/503
  reduce concurrency, success increments after a timer.
- Transport is OpenAI-compatible: base URL + `chat.path`, auth scheme, params,
  `request_json` last. Streaming parses `data:` frames and `[DONE]`.
- SSE events (`queued`, `start`, `delta`, `done`, party events, `snapshot`,
  `throttled`, `cancelled`, `error`, `job_done`) are replayable per chat/job.
- `<preplan>` blocks are extracted into summaries and stripped from visible
  output.

## Swipes and party

- Swipe variants are durable per chat and per member (`0` = main reply).
- Regenerate persists the current reply, streams a new variant, and commits on
  timeout, new user prompt, or explicit commit.
- Party members are chat rows `id=0` (user) / `>0` (NPC) with typed config.
- Replies may be individual or grouped; grouped output is parsed from
  `<turn character="Name">` blocks. `OFFSTAGE` hides a member.

## Images

- Image targets are `image` connections, or `multimodal` with image capability.
- `image_textgen` connections generate prompts for two-step providers.
- Settings precedence: built-in defaults → user config → card style → target
  connection → chat patch.
- Images are display-only rows interleaved with chatlog positions; they are
  never chatlog rows.

## Compression and summaries

- Browser worker (LLMLingua-2) is the primary compressor; it writes
  `chatlog.compressed_text`.
- Server compressor is a no-op stub.
- Summary head uses `chatlog.summary` from `<preplan>` extraction.
- Compression is opt-in and leader-elected via Web Locks.

## Frontend state

- `state/store.ts` is the reactive singleton for active chat.
- `state/reply-runtime.ts` owns the queue and the live/reattached reply handlers.
- `state/health-monitor.ts` polls keepalive/server/provider health.
- `state/navigation.ts` owns open/bootstrap/history.
- `state/compressor-runtime.ts` owns the compression worker/lock.
- `components/chat-workspace.ts` owns the active-chat layout;
  `components/app-overlays.ts` composes modals.
- Cross-window sync uses BroadcastChannel; child windows are the same bundle
  with `?window=`.

## Config and defaults

- Bootstrap flags/env: listen, data dir, universe root, webui root, defaults
  path.
- `templates/defaults.json` supplies base prompts and app bootstrap values.
- Runtime config lives in `App_Core.config` and the single `user` row.
- Per-chat overrides live in `universe_settings`.

## Security

- Secrets are AES-256-GCM at rest; plaintext never leaves the server.
- API rows reference secrets by name; deletion is blocked while referenced.
- Remote exposure is expected through a tunnel/VPN; localhost is the default.
- Path resolution must stay under the data directory for served assets.
