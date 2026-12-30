# Speech

**Purpose.** Read committed rows aloud, with a voice per speaker. Audio is derived data: it never changes a row, the prompt, or a turn, and it can always be made again.

## Model

- **Connection type `tts`:** the OpenAI-style speech endpoint of the `openai`, `openrouter`, and `nanogpt` protocols (`{model, input, voice, response_format}` in, audio bytes out). A local server that speaks the same API, such as Kokoro-FastAPI, is an `openai` API with its base URL. Connection options: `voice`, `response_format` (`mp3`, `opus`, `aac`, `flac`, `wav`; raw PCM cannot be chosen because browsers cannot play it), `speed`, `instructions`, `extra_params`.
- **Action `speech {row_id}`** on the chat queue, job kind `tts`, between text and image in priority. It runs in a lane of its own beside the chat's other actions, and its target lock is the row, so neither a reply nor speech waits for the other. A missing row (404) or no usable connection (400) is refused before it is queued.
- **Format:** with none chosen, `mp3` is asked for, except where a voice refuses it: `wav` for Gemini at NanoGPT and OpenRouter and for Groq; raw PCM for HeyGen at OpenRouter, which the server wraps as WAV (rate from the content type, else 44.1 kHz mono).
- **Services without this address:** xAI, Mistral, Google Gemini, MiniMax and Novita speak through APIs of their own, and Fireworks and ArliAI document no speech, so a `tts` connection to them fails (their documentation, 2026-12-30).
- **Jobs:** NanoGPT answers ElevenLabs models with a ticket instead of sound (`status: pending`, `runId`). The call asks `/api/tts/status` until the job is done (at most 3 minutes) and downloads the sound from the address it names, with the guard of picture downloads.
- **Parts:** the row's selected text is cut at sentence ends into a short first part and longer following ones, spoken in order, so sound starts early without a streaming protocol. All parts of one reading use the connection as it was when the job started; a change to it counts from the next reading. Each finished part is an `artifact` event `{kind: "audio", row: {id, row_id, part, parts, text, voice, mime}}`; bytes come from `GET /chats/{id}/audio/{audioID}/bytes` (Range supported).
- **Text:** markup, tags, code, and pictures are dropped. `speech.read` is `all` or `dialogue` (only quoted text). A text with nothing to say ends the job with `parts: 0`.
- **Voices:** the speaker's voice is the character sheet's `voice` for a party member or the user's persona, else the universe card's `voice`, else the connection's. When `speech.narrator_voice` is set, text outside quotes uses it.
- **Voice list:** `GET /apis/{id}/voices?model=` gives `{voices: [{id, name?}]}` for a speech model: `/audio/voices` of a local server (Kokoro-FastAPI), `supported_voices` of OpenRouter's speech models, `supported_parameters.voices` of NanoGPT's. A provider without a list (404, 405, 501) or a model that names none gives an empty list. The list is a help for picking; any typed name is sent as it is.
- **Preview `speech.preview {connection_id, voice?, text?}`** on the profile-wide queue (`POST /guided/actions`), job kind `tts`: a tts connection says one short text (at most 300 characters; a sample sentence when empty). The job announces `{kind: "audio_preview", row: {id, connection_id, text, voice, mime}}` and its outcome is `{audio_id}`; bytes come from `GET /speech/previews/{audioID}/bytes`. Each preview is a new provider call, so it also proves that the connection works. The newest few stay in memory only.
- **Settings:** `speech.connection_id`, `speech.read`, `speech.narrator_voice`, `speech.auto` of the chat, copied from the profile when the chat is made ([creation defaults](configuration.md#creation-defaults)) and read when the job runs. `speech.auto` (new replies are read by themselves, off) is only kept here: the client asks for each reading ([composer](../../ui/nuxtui/docs/composer.md)).

## Storage

- `chat_audio` holds one line per spoken part, keyed by the hash of connection, model, options, voice, and text. Playing a row again, or after swiping back to an earlier variant, asks the provider for nothing.
- Bytes are at `audio/<chatID>/<audioID>.<ext>` in the media store; the type is sniffed from the bytes and anything that is not playable audio is a provider error.
- Audio of a deleted row is not served from that moment. Its file goes with the next speech job of the chat or with the chat itself (audio of rows a running regenerate may put back stays), as does audio of a row whose text, voice, or connection changed.
- `DELETE /chats/{id}/audio` and `DELETE /account/media/audio` (all chats) remove the lines and files and answer with the bytes freed. A reading under way goes on and keeps the parts it makes from then on.
- A branch starts without audio; exports carry none.

## Ownership

| Concern | Owner |
|---|---|
| `chat_audio`, parts, voices per part, previews, the job | `internal/speech` |
| Provider call, options, voice list | `internal/provider`, `internal/api` |
| Settings and the speaker's voice | `internal/space` (`speech_hooks.go`) |
| Files and audio types | `internal/media` |

## Failure modes

- A failed part ends the job with its error; the parts before it stay and are reused by the next try. So does the [media limit](media-limit.md), before the provider is asked.
- Cancel stops before the next part. A cancel that names no action takes the reply first. Closing the window does not stop the job.
- The chat is deleted while it is read: the provider call stops and the job is cancelled.
- The row is deleted while it is read: the job is cancelled and keeps nothing new.
- Voice names belong to a provider. After switching connections, voices the new one does not know are refused by it with its own message.

## Future hooks

- Cost: each call is in the [usage list](usage.md) by characters and seconds of sound.
