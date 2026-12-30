# Model call usage

Purpose: let the user compare what role play costs and check the app's numbers
against the provider's own records.

## Ownership

- `internal/provider` reports each tagged call once, when it ends
  (`calls.go`; pictures and speech in `media_calls.go`). It is the single point every call passes through,
  so parallel calls and retries each produce their own record.
- `internal/usage` alone writes and reads `llm_call`: in the chat database, or in
  the profile database for a call that belongs to no chat (a library entity's
  picture or guided text, a manual compression).
- Callers only attribute a call (`provider.CallTag`: chat, purpose, job,
  stage). A call without a purpose, such as a connection test, is not recorded.

## Guarantees

- Provider-reported counts and local estimates are stored apart. Provider
  counts exist only when the response carried usage; a stopped or failed call
  usually has estimates only.
- `prompt_tokens` is the whole prompt, cached part included. Anthropic-shaped
  `input_tokens` has the cache read and write counts added to it.
- The provider's usage object is kept verbatim, with the response id, served
  model and served provider, for matching against provider records. The line of
  a call starts with the served provider ("via DeepInfra"), so that a cache lost
  to a switch of upstream can be seen.
- `cost_usd` is only what the provider reported. `est_cost_usd` prices the call
  from the prices the API's own model list states, else the model catalog's, at call time and is empty when the price is unknown (see [providers.md](providers.md)).
  On a subscription that charges nothing to the balance, the provider's list
  price (OpenCode `list_cost`) is recorded as its cost.
- NanoGPT states what a picture cost beside the reply (`cost`), so its pictures have a
  billed cost, with reference pictures included.
- Picture and speech calls count what providers bill them by: `images`,
  `input_chars`, and `audio_seconds` (read from MP3, WAV and Ogg Opus; 0 when
  the format does not say). They carry no token estimates. A speech reply has no
  usage object, so its cost is always an estimate; its response id is the
  provider's `X-Generation-Id` header when sent.
- Speech is priced per character, or per second plus input tokens; pictures by
  reported tokens when the model has a picture token price, else per picture. Prices by
  pixel, size or quality are not known, so those calls have no estimate.
- A track is priced by NanoGPT's own music list: per track, per second, or per interval
  begun, with its minimum. A model billed by computing time has no estimate. The list is
  read again with the chat list, once a day.
- The request body (no headers, so no credentials) is kept for the newest 100
  calls of each database that have one; speech calls keep none, as their text is the
  chat row's.
- Requests and error texts are deleted after `usage.details_days` (profile, 14 by default), at
  reads, at new records, and twice a day in all chats. The call stays with its counts, cost and
  timing, marked `details_expired`. Chats, messages and pictures are never touched.

## Rebuilds and appends

- Every call with a chat prompt carries `build`: whether the prompt was rebuilt
  and why (reasons: [prompting-scroll.md](prompting-scroll.md#rebuild-or-append)),
  `build_ms` (the engine's time to put the prompt together), the context size and
  model limit, and the instruction and lore tokens. Older records have none and are
  not counted, so a chat counts from its first tracked turn (`since`).
- `builds` in the chat overview counts turns of the main reply. A turn is a sent
  message with its retries, swipes and continues; a send that got no answer and
  the next one are the same turn. It is a rebuild when any of its calls rebuilt.
- `rebuild_time` and `append_time` take one measurement per turn, from the call
  that set its kind, so fast swipes do not flatter the averages.
  `first_token_ms` is the provider's part of the wait, `build_ms` the app's.
- `hint` (also `rebuild_hint` in the context preview) appears while recent turns
  keep rebuilding for `room`; no other reason counts. `scroll.RebuildHint` owns the
  rule: at least 3 such turns, closer together than a quarter of the automatic interval
  of the context size (2 to 4 turns), at the current context size. Turns that fill the
  room and then cause a rebuild are the normal cycle and never raise it. It is information
  only; a client may offer to hide it.

## Failure

Recording is diagnostic: a failed write is logged and dropped and never fails
the reply. Records are deleted with their chat and are not copied to branches.

## Routes

`GET /chats/{id}/usage`, `GET /chats/{id}/usage/{call}`, `GET /usage`
(totals per chat, and `other` for calls that belong to no chat), `GET /usage/other`,
`GET /usage/other/{call}`.
