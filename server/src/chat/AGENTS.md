# chat tripwires

- Every logical mutation takes `lockChat` (64 shards); never hold it across a provider call.
- One transaction per logical mutation: session init, settings patch, group commit/reopen, range delete, branch.
- `chat` writes raw rows only; `compressed_text` belongs to the compressor, summaries to command rules.
- `position` orders history; `id` is identity only; rebalancing changes positions, not ids.
- Party row 0 is the user; NPC ids come from `party.next_id` and never recycle.
- A settings patch validates the whole patch and writes all keys together; a rejected patch leaves drafts and queued work untouched.
- A branch copies into the destination in one transaction and never modifies the source; media copies are compensating.
- FTS triggers are the only search writers; reply, edit, delete, and branch paths carry no search code.
