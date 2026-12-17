# Companion

Optional Python sidecar providing LLMLingua-2 prompt compression over a loopback HTTP API. The Go server supervises it; its absence must never block server boot.

## Docs

- Human overview and quick start: [README.md](README.md)
- Environment setup, interpreter resolution, fallbacks: [docs/setup.md](docs/setup.md)
- Run flags, ports, models, troubleshooting: [docs/operations.md](docs/operations.md)
- Loopback protocol contract: [docs/protocol.md](docs/protocol.md)
- Server supervision and compression service: [../server/docs/companion.md](../server/docs/companion.md)

## Rules

- This project owns its Python environment, setup/test scripts, and docs; root `scripts/`/packaging only bundle its sources and scripts.
- Code is copied unchanged from the legacy tree; new behavior follows the design pages above. Missing Python never blocks server boot.
