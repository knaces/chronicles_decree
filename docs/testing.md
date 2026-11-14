# Testing

## Layers

| Layer | Location | Runs in CI |
|---|---|---|
| Go unit/integration | `server/src/**/*_test.go` | yes |
| Go race suite | same | yes, Linux |
| Webui state/logic | `webui/app/src/**/*.test.ts` (node) | yes |
| Webui components | `webui/app/src/components/**/*.test.ts` (happy-dom) | yes |
| Docs generator | `server/cmd/docsgen/*_test.go` | yes |
| Browser smoke | `scripts/e2e/` (CDP + mock provider) | optional/local |

## Commands

Go, from `server/`:

```bash
go vet ./...
go test ./...
go test ./src/api/ -run TestResolveConnection -v
go test -race ./...        # CI Linux; needs CGO
golangci-lint run ./...
```

Webui, from `webui/`:

```bash
npm test
npm run build
```

Everything:

```bash
./scripts/check.sh
```

PowerShell: `powershell -ExecutionPolicy Bypass -File .\scripts\check.ps1`.

## Go tests

- Each package uses temp directories for storage.
- Migrations have legacy-upgrade tests.
- HTTP tests use `httptest` and shared fixtures in `httpapi_test.go`.
- Chat/job/image tests use mock providers and temp stores.
- Keep tests parallel where they do not share globals.

## Webui tests

- State/controller tests run in the node environment by default.
- Component tests use `// @vitest-environment happy-dom` (or the config glob).
- The store is a singleton; component tests should mock it or reset its fields.
- `virtual-list` and windowing helpers have pure tests for range math.

Current component coverage targets:

- `lorebook-entry-editor` — input/keyword/name/save/remove events.
- `universe-editor` — form/JSON switching, save payload, hidden-field
  preservation from the Lorebook tab.
- `chat-history` — 120-turn window, load-older growth, button disappearance.

## Docs generator tests

`server/cmd/docsgen` tests route extraction from a fixture, marker scanning and
exclusions, schema rendering against a temp database, and deterministic output.
CI runs `go run ./cmd/docsgen -root .. -check`.

## Browser smoke harness

`scripts/e2e/` is an optional local harness:

- `mock-provider.mjs` — OpenAI-compatible chat/mock endpoint.
- `ui-smoke.mjs` — landing, universe editor tabs/save, lorebook entry.
- `ui-reply-smoke.mjs` — live reply through `ReplyRuntime`.
- `run.ps1` / `run.sh` — temp data/templates, server, provider, browser, cleanup.

Requirements: Node 22+ (global `WebSocket`), Go, and Edge/Chrome. Set
`CHRONICLES_BROWSER` to an executable if auto-detection fails. The runner exits
successfully with a skip notice when no browser is available unless
`-RequireBrowser` / `--require-browser` is passed.

## Coverage

- CI can upload `coverage.out` from `go test -race -coverprofile`.
- No threshold is enforced yet; see D-011.
- When adding tests, prefer behavior-level assertions over implementation
  details.

## What to add for a change

- New Go behavior: package test or HTTP test.
- New state/controller: node test with mocked I/O.
- New component behavior: happy-dom test.
- New route: routing doc + generated routes check.
- New table/column/migration: migration test + generated schema check.
- New doc tooling: fixture/golden test.
- User-visible flow spanning server+UI: extend `scripts/e2e`.
