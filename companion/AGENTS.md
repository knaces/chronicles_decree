# Companion

Optional Node.js sidecar providing LLMLingua-2 prompt compression over a loopback HTTP API. The Go server supervises it; its absence must never block server boot or raise an alarm.

## Docs

- Human overview and quick start: [README.md](README.md)
- Setup and what it installs: [docs/setup.md](docs/setup.md)
- Run flags, ports, models, troubleshooting: [docs/operations.md](docs/operations.md)
- Loopback protocol contract: [cdecr_companion](../.chronicles_code/contracts/cdecr_companion.md)
- Server supervision and compression service: [ddecr_companion.1](../.chronicles_code/designs/ddecr_companion.md)

## Rules

- This project owns its packages, lockfile, build, tests, and docs; root `scripts/`/packaging only build and bundle it.
- The compression algorithm, model manifest, and ONNX session code belong to the browser engine (`../ui/nuxtui/src/compression/`). `build.mjs` bundles them; never copy them here.
- `npm test` builds and runs the protocol tests without a model or network.
