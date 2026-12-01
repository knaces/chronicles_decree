# Stored-request replay

Open work for D-083. Owners: `server/src/api/`, `server/src/chat/`, and `webui/app/src/components/chat/`.

- Re-send a turn's exact captured provider body and show the response without persisting it.
- Needs a raw-body passthrough in the `api` protocol layer; the transport rebuilds bodies from messages.
- Choose between OpenAI-compatible and KoboldCpp response parsing.
- Captured payloads are opt-in and capped at 1 MiB.
- Trigger: a drift/regression is hard to attribute from the preview alone, or replay is requested for provider debugging.
