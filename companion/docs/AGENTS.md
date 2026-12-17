# Companion docs

Optional Python compression sidecar (LLMLingua-2 over loopback); the Go server supervises it and absence never blocks boot.

- [README.md](../README.md) - overview and quick start.
- [setup.md](setup.md) - environment, interpreter resolution, fallbacks.
- [operations.md](operations.md) - run flags, ports, models, troubleshooting.
- [protocol.md](protocol.md) - loopback protocol contract.
- Server supervision and compression service: [../../server/docs/companion.md](../../server/docs/companion.md).
- Standards (skeleton, line budgets, ASCII, present tense): [../../docs/AGENTS.md](../../docs/AGENTS.md).

Rules: this project owns its Python environment, setup/test scripts, and docs; root `scripts/`/packaging only bundle sources and scripts.
