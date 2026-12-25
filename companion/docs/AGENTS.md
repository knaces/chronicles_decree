# Companion docs

Optional Node.js compression sidecar (LLMLingua-2 over loopback); the Go server supervises it and absence never blocks boot.

- [README.md](../README.md) - overview and quick start.
- [setup.md](setup.md) - what setup installs, and where.
- [operations.md](operations.md) - run flags, ports, models, troubleshooting.
- [protocol.md](protocol.md) - loopback protocol contract.
- Server supervision and compression service: [../../server/docs/companion.md](../../server/docs/companion.md).
- Standards (skeleton, line budgets, ASCII, present tense): [../../docs/AGENTS.md](../../docs/AGENTS.md).

Rules: this project owns its packages, build, tests, and docs; root `scripts/`/packaging only build and bundle it.
