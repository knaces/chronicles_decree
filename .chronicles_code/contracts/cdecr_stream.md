---
id: cdecr_stream
kind: contract
---
# Stream events: server and interface

A stream is a projection, never the owner of state: the committed turn is the truth. Every event has an id and a name; a client that lost the connection resumes with `Last-Event-ID`, and an unknown or lost job answers 410 `job_lost`. A REST snapshot is always a valid baseline, and the interface applies events once, in its sync layer, as documents. Full rules: ddecr_chat, under streaming.

refs: server/internal/generation/, server/internal/httpapi/, ui/nuxtui/src/sync/
