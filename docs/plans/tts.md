# TTS Pipeline (D-005) — plan

**Status:** deferred (low priority). The plan is saved for later; the
provider/transport choice is pending. Nothing in this document is scheduled.

## Goal

Generate audio from an assistant turn (or explicit text) on a `tts` connection,
decoupled from text streaming, stored per chat and playable in the WebUI. The
shape mirrors the image pipeline: connection type + provider registry + job kind
+ media assets + layered settings + UI.

## Provider decision

**Recommended:** an OpenAI-compatible `POST {base}/audio/speech` adapter
(`{model, input, voice, response_format, speed}` in, audio bytes out). It covers
OpenAI, LocalAI, openedai-speech, and most proxies with one adapter, and the
registry leaves room for local/native adapters later.

Alternatives:

- **Browser Web Speech API** — no server pipeline or storage; voices are
  OS-dependent and cannot be attached to turns.
- **Piper sidecar** — fully offline, but a bundled binary/model download and a
  companion lifecycle (like the compressor sidecar).
- **KoboldCpp native TTS** — only if its endpoint is stable enough to pin.

The plan below assumes the OpenAI-compatible adapter; a different choice changes
only `tts/<provider>.go` and the connection-form fields.

## Connections

- Add `tts` to `api.validType` (`chat | image | multimodal | image_textgen | tts`).
- `ConnectionConfig` TTS fields: `tts_voice`, `tts_model`, `tts_format`
  (`mp3|wav|opus|flac`), `tts_speed`, `tts_path` (default `/audio/speech`),
  `tts_language` (optional), `tts_max_chars` (default 4000), and
  `tts_request_json` merged into the body last (like `params.image.request_json`).
- The connection form shows voice/model/format/speed/path/extra JSON for TTS
  rows; model uses the provider datalist with manual fallback.
- Capability predicate `isTTSCapable` in `state/connections.ts`; TTS rows are
  excluded from chat/image pickers.

## Storage

- Chat schema **v7** (v6 is image variants): table `tts` with
  `id, turn_id, member, text, voice, model, format, mime, path, bytes,
  duration_ms, status (queued|generating|ready|error|cancelled), error,
  created_at, updated_at`.
- Assets live in `<data>/audio/<chatID>/<ttsID>.<ext>` through the existing
  `media` store (add an `audio/` root beside `images/`), so path containment and
  chat-folder deletion are reused.
- Startup marks `queued|generating` rows as `error: interrupted` (jobs are
  in-memory, like images).
- Deleting a chat or a turn range deletes its audio rows and files.

## API

- `POST /chats/{id}/tts {turn_id?, member?, text?}` → 202 `{job, tts}`; requires
  a resolved TTS connection.
- `GET /chats/{id}/tts?turn_id=` → clip rows for the turn (or recent clips).
- `GET /chats/{id}/tts/{ttsID}` → audio bytes with the stored MIME and
  `Cache-Control: private, max-age=31536000, immutable` (ids are unique).
- `DELETE /chats/{id}/tts/{ttsID}` → remove row + file.
- `POST /chats/{id}/tts/{ttsID}/regenerate` → re-synthesize in place (optional,
  phase 2).
- Job events `tts_start` / `tts_done` / `tts_error` carry the row; `/jobs`
  exposes kind `tts`.

## Job pipeline

- `JobKindTTS` with `PriorityTTS = 1` (already reserved between text and image).
  Target `(chat, member, "tts")`, shared queue/pool limits.
- Runner: resolve connection + secret → read the turn text (already
  `<preplan>`-stripped) → chunk to `tts_max_chars` at sentence boundaries →
  synthesize → write the asset → update the row → emit events.
- Chunking: mp3/opus chunks concatenate safely. For wav/flac, text over the
  limit is rejected with a validation error instead of producing corrupt audio
  (the default format is mp3).
- Cancellation deletes the partial row and file.
- Optional auto-read (phase 2): after the main reply, enqueue when
  `user.config.tts.auto` is on.

## Settings

- `user.config.tts`: `enabled`, `connection`, `voice`, `model`, `format`,
  `speed`, `max_chars`, `auto` (off by default), `auto_scope`
  (`main|main+party`).
- Per-chat sparse `tts.settings` via `PATCH /chats/{id}` (connection, voice,
  auto) with `clear`, resolved through the shared sparse-settings engine.
- Settings → **Speech** tab for profile defaults; Chat Settings gains a Speech
  section only if per-chat voices are wanted (start profile-only to keep the
  first cut small).

## UI

- `turn-view` actions gain a **speak** button on assistant turns. It posts the
  TTS request, shows queued/generating state, and renders a compact audio player
  (play/pause/seek) under the message when ready.
- `media-rail` gains an **Audio** section for the latest turn's clips.
- Settings → Speech edits the profile defaults and offers a short "test voice"
  field (optional).
- One clip per turn/member; regenerate replaces the row and file. A failed clip
  shows the error and can be retried.

## Tests

- Provider: path/auth/body/headers, response MIME, error mapping, `Retry-After`.
- Chunking: sentence boundaries, max chars, concatenation rules, wav rejection.
- Storage: CRUD, chat delete, range delete, interrupted startup.
- Jobs: priority (text > tts > image), cancel, queue limits, target lock.
- Routes: auth, 404s, content type, delete cleanup.
- UI: capability predicate, speak action state, player rendering, settings
  payloads.

## Rollout

1. Schema v7 + storage + media helpers.
2. Provider registry + OpenAI adapter + job runner + routes.
3. Settings + connection form + capability predicates.
4. Speak/playback UI + media rail.
5. Optional auto-read.
6. Docs, `scripts/check.ps1`, live smoke against an OpenAI-compatible endpoint.

## Open questions

- Provider: OpenAI-compatible (recommended) vs browser-only vs Piper.
- Auto-read default (plan: off) and whether party replies can auto-read.
- Per-member voices for party turns (phase 2).
- Whether to keep per-chunk clips for very long text instead of concatenation.
