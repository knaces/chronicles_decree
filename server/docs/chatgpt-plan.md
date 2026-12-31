# ChatGPT plan

**Purpose.** Pay chats with the ChatGPT plan the user already has. OpenAI offers this as [Sign in with ChatGPT, plan usage](https://developers.openai.com/siwc/token-sharing-open-source) for open-source and locally hosted apps. It is a preview and may change. Checked 2026-12-27.

## What OpenAI allows

- A locally hosted app may use it without asking. A paid or remotely hosted one needs OpenAI's approval, so an installation shared with other people is not covered, and a plan is for its owner only.
- The app registers itself at the first sign-in (`dynamic_agent_client`). Another program's client id, such as the Codex one, is never used.
- Uses count toward the plan's own limits, together with ChatGPT. OpenAI decides what share another app gets.

## Ownership

| Concern | Owner |
|---|---|
| OAuth steps, token refresh, sign-out | `server/internal/chatgpt` |
| Tokens at rest | `secrets`, one record per account under `chatgpt:<id>`; `chatgpt:host` names this installation to OpenAI |
| Requests, streams, model list | `chatgpt` protocol in `server/internal/api/chatgpt.go` |
| Which API uses which account | the API row's `secret_name` |
| Sign-in form | `ui/nuxtui/src/components/connections/ChatGptSignIn.vue`; wording from [OpenAI's guidelines](https://developers.openai.com/siwc/ui-ux-guidelines) |

## Signing in

1. `POST /chatgpt/sign-ins` starts an attempt (PKCE, state, nonce) and returns OpenAI's page. One attempt waits at a time, for 15 minutes.
2. OpenAI sends the browser back to `http://127.0.0.1:<port>/auth/callback` and accepts no other address, whatever address the app is opened at. A listener there finishes the sign-in when the browser runs on the server's computer.
3. From a phone, another computer, or with the server in a container, the browser shows a page it cannot open. The user pastes its address into the form (`POST /chatgpt/attempts/{id}/finish`). Its code works once, and only with the verifier that stays on the server, so plain HTTP at home does not expose the account.
4. The ID token is checked (RS256 signature, issuer, client, nonce, expiry) before anything is stored.

Access tokens last an hour and are renewed 5 minutes ahead, one renewal at a time because a refresh token works once. A sign-in unused for 30 days ends.

## Guarantees

- Tokens go to OpenAI's address only: a `chatgpt` API has no address of its own to set, and no other protocol takes a `chatgpt:` secret.
- Tokens are in no answer, log, error text, or export. `/secrets` neither lists nor changes these records.
- Signing out revokes the session and drops the tokens. The account stays listed while an API uses it. When OpenAI could not be told, the user is told to disconnect the app in ChatGPT.

## Requests

`POST /responses` with `store: false`, always as a stream. Every message keeps its place; system messages become `developer` ones, because system items are refused. The `instructions` field is not used: in the other program named below, on a real plan, 56% of the prompt was read from the cache with it, and 83% of a possible 83% with the same text as the first `developer` message (2026-12-30, a few conversations). `prompt_cache_breakpoint` and `prompt_cache_options` are refused there and never sent. Of the options only `reasoning_effort` and the prompt cache key are sent: the plan refuses temperature, top P, a reply limit, and `previous_response_id`. It answers chats only. The prompt cache key also goes along as the `session_id` header: with the key in the body alone the plan replaces it with a new one on every request, and nothing is read from the cache (measured in another program of the same author, 2026-12-30: three calls of 7.2k tokens read 0, 0, 0 before and 0, 7206, 7225 after). OpenAI's pages do not mention the header. Calls without a key, such as guided adds, send neither. No cost is shown, as nothing is billed per token.

## Failure modes

- Plan used up: an error that names the usage page, not tried again.
- Plan use not allowed at sign-in: the API says so, and signing in again asks for it.
- Session ended at OpenAI: tokens are dropped and the API asks for a new sign-in.
- Sign-in service unreachable: the current token serves until it ends, then the reply fails and can be tried again.

Not built: reasoning summaries, web search, WebSocket transport.
