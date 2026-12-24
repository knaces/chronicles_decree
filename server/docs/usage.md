# Model call usage

Purpose: let the user compare what role play costs and check the app's numbers
against the provider's own records.

## Ownership

- `internal/provider` reports each chat-attributed chat call once, when its
  stream ends (`calls.go`). It is the single point every call passes through,
  so parallel calls and retries each produce their own record.
- `internal/usage` alone writes and reads `llm_call` in the chat database.
- Callers only attribute a call (`provider.CallTag`: chat, purpose, job,
  stage). A call without a chat is not recorded; image generation itself is not
  recorded.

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
- The request body (no headers, so no credentials) is kept for the newest 100
  calls of each chat.

## Failure

Recording is diagnostic: a failed write is logged and dropped and never fails
the reply. Records are deleted with their chat and are not copied to branches.

## Routes

`GET /chats/{id}/usage`, `GET /chats/{id}/usage/{call}`, `GET /usage`.
