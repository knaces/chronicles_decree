---
id: cdecr_ui-api
kind: contract
---
# HTTP API and UI-state datastore: server and any interface

The server knows nothing about an interface's framework, routes or storage. Interfaces use the REST routes, the streams (cdecr_stream) and the generic UI-state rows `(ui, namespace, key, scope)`, whose values the server never reads. Request and response shapes are generated into `docs/generated/http-contract.json`; the interface generates its types from that file and `npm run check:contract` fails on drift. Writes carry the expected revision; a mismatch answers 409 with the current row.

refs: docs/generated/http-contract.json, server/internal/httpapi/, server/internal/uistate/, ui/nuxtui/src/contracts/
