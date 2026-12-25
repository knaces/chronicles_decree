# Speech (D-005)

**Purpose.** Read replies aloud, with a voice per speaker. Speech is derived from a committed row; it never changes the row, the prompt, or the turn.

## Decisions

- **Connection type `tts`**, one adapter: OpenAI-style `POST /audio/speech` (`model`, `input`, `voice`, `response_format`) with a binary reply. Hosted providers and local servers such as Kokoro-FastAPI speak it; others need no code until asked for.
- **Action `speech {row_id}`** on the chat queue with the reserved job kind `tts`, priority between text and image. It does not lock the turn, and a later reply does not wait for it.
- **Storage:** table `chat_audio(id, row_id, part, text_hash, voice, model, path, mime, duration)`; bytes at `audio/<chatID>/...` in the media store. The hash covers the selected variant, voice, and model: an edit or another variant makes the audio stale, and playing it again after a swipe back costs nothing. Rows delete their audio through the media hooks images use.
- **Parts:** the text is split at sentence ends into parts of a few hundred characters, so the first sound comes early without a streaming protocol. The UI plays parts in order as their `artifact` events arrive.
- **Text preparation:** strip markup and action tags; optional rule to speak only quoted dialogue, or narration in the narrator voice and dialogue in the speaker's.
- **Voice choice:** character sheet voice, else the universe card's narrator voice, else the connection default.
- **Autoplay** happens only in the window that sent the message; browsers block sound without a user gesture elsewhere.

## Phases

1. Server: connection type, adapter, action, table, byte route, voice fields. Contract and mock included.
2. UI: play button per reply, voice pickers, autoplay switch, queue of parts in the shared sync layer.
3. Dialogue/narrator split and party voices.

## Open points

- Usage is priced per character or per audio token depending on the provider; the usage ledger needs a unit column before costs can be shown.
