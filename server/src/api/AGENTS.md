# api tripwires

- An API row owns protocol/endpoint/auth; a connection owns type/model/params. Never duplicate settings across them.
- Protocols are a closed set; unknown protocols reject at validation, not at request time.
- `transport.go` owns provider request/response shape, auth schemes, streaming parse, and regex boundaries.
- `chat` never re-implements transport framing or provider error parsing; extend `api` and its tests.
- Chat/image options come from `api.ChatOptionsFromParams`/`ImageOptionsFromParams`; no second owner.
- Resolve secrets by name; never log or persist plaintext; deletion is blocked while referenced.
- Streaming faults map to `apperr.ErrUpstream`; an idle stream is closed by the transport cap.
