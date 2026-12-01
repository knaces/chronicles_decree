# Testing

## Layers

| Layer | Location | Runs in CI |
|---|---|---|
| Go unit/integration | `server/src/**/*_test.go` | yes |
| Go race suite | same | yes, Linux |
| Auth/session/migration | `server/src/auth/`, `bootstrap/`, `storage/` | yes |
| Profile isolation | `server/src/space/` + HTTP tests | yes |
| Webui state/logic | `webui/app/src/**/*.test.ts` (node) | yes |
| Webui components | `webui/app/src/components/**/*.test.ts` (happy-dom) | yes |
| Docs generator | `server/cmd/docsgen/*_test.go` | yes |
| Coverage floors | `server/cmd/covercheck/`, `webui/vitest.config.ts` | yes |
| Browser smoke | `scripts/e2e/` (CDP + mock provider) | advisory (manual/tag) |

## Commands

Go, from `server/`:

```bash
go vet ./...
go test ./...
go test -coverprofile=coverage.out ./...
go run ./cmd/covercheck -profile coverage.out
go test ./src/api/ -run TestResolveConnection -v
go test -race ./...        # CI Linux; needs CGO
golangci-lint run ./...
```

Webui, from `webui/`:

```bash
npm test
npm run test:coverage   # v8 report + thresholds (see Webui coverage)
npm run lint:unused   # tsc --noUnusedLocals --noUnusedParameters
npm run build
```

Everything:

```bash
./scripts/check.sh                    # tests + coverage floors + docs + webui
./scripts/check.sh --skip-coverage    # faster test-only pass
```

PowerShell: `powershell -ExecutionPolicy Bypass -File .\scripts\check.ps1`
(`-SkipCoverage`, `-Race`). `-Race` needs CGO and a C compiler; without one it
prints a skip note and CI keeps running the race suite on Linux (see
`scripts/check.ps1`).

## Coverage floors

`server/cmd/covercheck` fails the gate when the total statement coverage or a
curated foundation package drops below its floor. Floors sit a few points under
the committed baseline: raising one is routine, lowering one is a deliberate
decision to note in this file. Current floors live in
`server/cmd/covercheck/main.go` (total 65%; `action` 95, `chat` 72,
`chat/prompt` 90, `chatsettings` 60, `character` 75, `compressor` 65,
`httpapi` 58, `lorebooks` 84, `scroll` 80, `storage` 45, `universe` 68,
`user` 32).

### Webui coverage

`npm run test:coverage` reports v8 coverage (text summary + HTML in
`webui/coverage/`) and fails below the floors in `webui/vitest.config.ts`:
statements 58, lines 58, functions 65, branches 70. The current baseline is
~61% statements/lines, ~69% functions, ~74% branches; the excluded inputs are
test files, the type-only modules, the raw API client, the compressor worker,
and the UI-kit showcase. `scripts/check` runs this instead of the plain test
run unless `--skip-coverage`/`-SkipCoverage` is passed.

## Go tests

- Each package uses temp directories for storage.
- Fresh DBs run the current baseline versions: system v3, profile v20, chat v9.
  Migrations are append-only; add a migration test when a version changes.
- HTTP tests use `httptest` and shared fixtures in `httpapi_test.go`.
- Chat/job/image tests use mock providers and temp stores. Image tests cover
  direct vs two-step jobs, the focus slot (terms, custom text, aliases), and
  connection focus-map precedence; WebUI command tests cover `/image`/`/img`
  parsing and the quick-reply contract.
- Auth tests cover conditional autologin, password changes, sessions, invites,
  last-admin protection, and profile-data deletion.
- API tests cover strict providers, endpoint modes, client-address fallback,
  and the native KoboldCpp transport.
- Storage window tests cover cursor boundaries, empty windows, filters, and
  `focus`; `BenchmarkTurnWindow10k` measures tail-window SQL.
- Keep tests parallel where they do not share globals.

## Webui tests

- State/controller tests run in the node environment by default.
- Component tests use `// @vitest-environment happy-dom` (or the config glob).
- The store is a singleton; component tests should mock it or reset its fields.
- `virtual-scroller` range/layout helpers have pure tests; `chat-history` tests
  assert visible-row virtualization.
- `history` config normalization and pull-window merges have node tests.

Component tests (happy-dom) cover the editors and shared
primitives end to end:

- lorebook entry editor: input/keyword/name/save/remove events and trigger
  groups; the universe and character editors: form/JSON switching, save
  payloads, hidden-field preservation, rule/scenario collapse; guided scenario
  G.Add (reference source, payload preview, Add/Back, close X).
- shared primitives: `ui-toggle`, `ui-picker`/`combobox`
  menu geometry, `token-count`, `ui-help`, `ui-tabs`, the image gallery,
  `prompt-dialog`, and the `pick-panel` filter/list behavior.
- screens: settings tabs/catalog (including the Generation workspace routing),
  connections and secret forms, party settings/triggers, chat settings, state
  notes, the history browser, the chat explorer, debug capture/terminal, and
  the PWA manifest/install metadata.
- composer and chat surface: prompt-bar send/Enter semantics (fine vs coarse
  pointer), quick replies/autocomplete, the reply queue, draft resync, and the
  turn/draft controllers.

## Docs generator tests

`server/cmd/docsgen` tests route extraction from a fixture, marker scanning and
exclusions, schema rendering against a temp database, and deterministic output.
CI runs `go run ./cmd/docsgen -root .. -check`.

## Browser smoke harness

`scripts/e2e/` is an optional local harness:

- fresh temp data dir; first-run setup creates the admin automatically
- single-user autologin is the default
- `mock-provider.mjs` — OpenAI-compatible and native KoboldCpp mock endpoints.
- `menu.mjs` — the one shadow-root traversal: installs page-side helpers
  (`window.__e2eMenu`) behind `data-menu-id`/`data-panel-path` and exports
  `installMenuHelpers`/`openMenu`/`clickMenuItem`/`menuHas`/`menuLabels`.
- `ui-smoke.mjs` — passwordless single-user setup, landing menu with Settings
  dropdown (tab routing + Users), universe editor tabs/save, lorebook entry.
- `ui-reply-smoke.mjs` — the tail-in-scroller reply path: greeting carousel
  commit, prompt-bar send with a streamed main reply committed from the tail,
  tail swipe/regenerate with variant commit, chat-settings tabs, Global →
  Settings → History deep link, and a native KoboldCpp stream. It resolves the
  live universe/scenario (ui-smoke may have copied the shipped card), asserts
  reply text on the server-side draft, and stays opt-in (`--reply`/`-Reply`);
  the CI advisory job passes it.
- Menu E2E paths use stable `data-menu-id` hooks rather than label matching.
- `run.ps1` / `run.sh` — temp data/defaults copy, server, provider, browser,
  cleanup; both resolve the packaged binary under `builds/<target>/`.

Requirements: Node 22+ (global `WebSocket`), Go, and Edge/Chrome. Set
`CHRONICLES_BROWSER` to an executable if auto-detection fails. The runner exits
successfully with a skip notice when no browser is available unless
`-RequireBrowser` / `--require-browser` is passed.

## Coverage

- `scripts/check` runs `go test -coverprofile` and `server/cmd/covercheck`
  (total + curated package floors); CI does the same after the race suite.
- `go run ./cmd/covercheck -profile coverage.out -list` prints every package.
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
