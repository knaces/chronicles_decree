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
  model and served provider, for matching against provider records.
- `cost_usd` is only what the provider reported. `est_cost_usd` prices the call
  from the model catalog at call time and is empty when the price is unknown.
  On a subscription that charges nothing to the balance, the provider's list
  price (OpenCode `list_cost`) is recorded as its cost.
- Picture and speech calls count what providers bill them by: `images`,
  `input_chars`, and `audio_seconds` (read from MP3, WAV and Ogg Opus; 0 when
  the format does not say). They carry no token estimates. A speech reply has no
  usage object, so its cost is always an estimate; its response id is the
  provider's `X-Generation-Id` header when sent.
- Speech is priced per character, or per second plus input tokens; pictures by
  reported tokens when the model has a picture token price, else per picture. Prices by
  pixel, size or quality are not known, so those calls have no estimate.
- The request body (no headers, so no credentials) is kept for the newest 100
  calls of each database that have one; speech calls keep none, as their text is the
  chat row's.

## Failure

Recording is diagnostic: a failed write is logged and dropped and never fails
the reply. Records are deleted with their chat and are not copied to branches.

## Routes

`GET /chats/{id}/usage`, `GET /chats/{id}/usage/{call}`, `GET /usage`
(totals per chat, and `other` for calls that belong to no chat), `GET /usage/other`,
`GET /usage/other/{call}`.
