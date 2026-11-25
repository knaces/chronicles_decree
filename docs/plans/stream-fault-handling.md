# Stream fault handling + empty replies (plan)

Status: **implemented 2026-11-23.** Implements fix-order item 1 from
[source-audit-2026-11-23b.md](../archive/audits/source-audit-2026-11-23b.md): A-01 (no bound on
a stalled stream), A-02 (mid-stream error frames and non-SSE 200 bodies are
swallowed), C-07 (an empty visible reply is committed as a blank turn). A-12's
kobold `finish_reason` token truncation was fixed in the same pass because it
lived in the reader being rewritten.

## Intended behaviour

1. **Provider stream faults fail the job, with a code.** A mid-stream
   `{"error":{...}}` frame, an `event: error` frame, a 200 response whose body is
   not SSE (HTML/JSON error page), and a stream that produces no data frames all
   return an error instead of `("", nil)`. A non-streaming 200 body carrying an
   `error` object does the same. Jobs end in `error` with code `upstream`
   (HTTP 502), and the SSE `error` event carries the provider message.
2. **A stalled stream cannot wedge a chat.** Streaming reads get an inactivity
   watchdog (default 180 s between body reads, reset per read) that closes the
   body and returns an error wrapping `context.DeadlineExceeded` (code `timeout`,
   HTTP 504). The outbound transport also gets `ResponseHeaderTimeout` (120 s) so
   a provider that never sends headers fails instead of hanging. `params.chat.
   timeout_secs` keeps its current meaning (a total timeout when set).
3. **No blank turns.** An empty reply never becomes a history row:
   - raw provider text empty → job error `upstream` ("provider returned an empty
     reply"); the user turn is kept, like any transport failure;
   - raw text present but emptied by response regex/actions → no draft, `done`
     with empty text, party phases still run (the user's rule suppressed the
     main reply deliberately);
   - an empty universe reaction → skip its draft and clear the pending
     placeholder, exactly like the party path;
   - regeneration that yields whitespace only is rejected and the group timer is
     re-armed so the previous variants are not left as a timer-less carousel;
   - `commitGroupLocked` skips whitespace-only variants for every kind as a
     last-resort invariant.

4. **Upstream failures are terminal.** `classifyFailure` treats
   `apperr.ErrUpstream` as a validation-class failure, so a 200 error page or an
   empty reply is reported once instead of being retried through the backoff
   ladder. (The live smoke caught this: the first implementation retried five
   times, delaying the error by 75 s.) Retrying is still correct for HTTP
   status failures (429/5xx), which keep their existing classification.

## Existing seams being extended

- `api.Client.Stream` → protocol `Stream` (`api/openai.go`, `api/kobold.go`) →
  `readStreaming` / `readKoboldStream` / `readNonStreaming` (`api/transport.go`).
- `apperr` sentinels + `Code()` and the single `writeError` mapping
  (`httpapi/route.go`) — one new sentinel, one new case.
- `chat.generateMainReply` draft creation (`chat/reply.go`), `addDraftVariant`
  and `commitGroupLocked` (`chat/draft_variants.go`), `streamUniverse`
  (`chat/party_universe.go`), regeneration (`chat/draft_regenerate.go`).
- Job error plumbing already exists: `JobView.Code`, SSE `error` event, and the
  WebUI's `generation.error`. No new channel is added.

## Files and tests

| File | Change |
|---|---|
| `server/src/apperr/apperr.go` | `ErrUpstream`, `CodeUpstream`; doc comment mentions HTTP 502 |
| `server/src/httpapi/route.go` | `writeError` case: `ErrUpstream` → 502 `upstream` |
| `server/src/api/transport.go` | chunk `error` field + message extraction; `sawData`/no-frame detection with a bounded body snippet; `readNonStreaming` error object; `idleReader` (timer per read, stops on close); `ResponseHeaderTimeout`; `DefaultStreamIdle` |
| `server/src/api/openai.go`, `kobold.go` | wrap `res.Body` with `idleReader`; kobold error frames and no-frame detection |
| `server/src/chat/reply.go` | empty-raw → `ErrUpstream`; skip draft when visible is empty (still emit `done`, still run phases) |
| `server/src/chat/draft_variants.go` | reject whitespace-only variants; commit skips them for all kinds |
| `server/src/chat/party_universe.go` | empty reaction → no draft, placeholder removed |
| `server/src/chat/draft_regenerate.go` | re-arm the group timer when a regeneration variant is rejected/empty |
| `server/src/api/transport_test.go` | error frame; `event: error`; HTML 200; JSON 200; stalled stream (idle var shrunk); existing DONE/reasoning/usage/401/cancel tests unchanged |
| `server/src/api/*kobold*_test.go` | error frame + combined `finish_reason` token (A-12's truncation is adjacent; fix only if it falls out naturally) |
| `server/src/chat/reply_test.go`, `draft*_test.go` | empty raw → job error + user turn kept; regex-emptied → no draft; empty regeneration → rejected, timer re-armed; commit never writes blank rows |
| `server/src/apperr/*_test.go` | code mapping for the new sentinel |
| `AGENTS.md` (reply pipeline bullet), this file, audit status row | document the fault/empty semantics |

WebUI: no change expected; `reply-runtime` already stores `generation.error`.
A regression test is added only if a manual check shows `onJobDone` leaving a
stale pending box when no draft was created.

## Decisions taken (flag if you disagree)

- **New machine code `upstream` / 502** rather than reusing `internal` or
  `validation`: the failure is neither the caller's fault nor a bug in our code,
  and the UI can style it as a provider problem. Additive — no existing code
  changes.
- **Raw-empty is an error; regex-emptied is not.** Suppression by a user rule is
  intentional; a provider returning nothing is not.
- **Idle default 180 s, constant for now.** Long-prefill local models need
  headroom; making it a per-connection option is deferred until someone asks.
- **The watchdog is inactivity-based, not total-time.** Total time would kill
  long valid generations; `timeout_secs` already covers the explicit case.

## Out of scope (stays in D-129/D-133)

Pool ceiling/lifetime and `Retry-After` (rest of D-129), atomic group commit
(C-05), the full failed-swipe recovery (C-06 beyond the timer re-arm), the
WebUI error-boundary filter (D-131), and the image-pipeline fixes (D-130).

## Verification

- `gofmt`, `go build ./...`, `go vet ./...`, `go test ./...`, `golangci-lint run`.
- New tests above, each pinned to the failure mode (no test asserts an empty
  variant as valid).
- Live smoke on the packaged build with NanoGPT (2026-11-23): a normal streaming
  reply still produced a draft (`done`); a connection pointed at a local stub
  returning `200 {"error":{"message":"smoke: gateway says no"}}` ended
  `state=error, code=upstream` with `provider failure: non-SSE response: smoke:
  gateway says no` and only the user turn in history. The first run took 75 s
  because the error was retried on the network backoff ladder; after
  `classifyFailure` was made terminal the whole two-flow smoke (including a real
  NanoGPT reply) finishes in ~6 s. Stub and data directories were throwaway;
  nothing in the repository data was touched.
- `scripts/docs.ps1` regenerated `docs/generated/tests.md` (new test names).
