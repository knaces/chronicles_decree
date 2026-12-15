# Companion

Optional Python sidecar providing LLMLingua-2 prompt compression over a loopback HTTP API. The Go server supervises it; its absence must never block server boot.

- Sidecar behavior and protocol: [docs/protocol.md](docs/protocol.md) (when implemented)
- Server integration: [../server/docs/companion.md](../server/docs/companion.md)
- This project owns its Python environment, setup/test scripts, and docs; root `scripts/`/packaging only bundle its sources and scripts.
