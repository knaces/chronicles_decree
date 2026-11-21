# Data structure: shipped defaults, defines vs configs

**Status:** Phase 0 (rename + split), Phase 1 (validation + provenance), and
Phase 2 (deployment override) landed 2026-11-20. Phase 3 is the implemented
asset policy (read-only template roots, private data under `users/<id>/`).
Phase 4 is partial: the legacy single-file loader still serves tests/fixtures
and `CHRONICLES_DEFAULTS_DIR` was not adopted.

## Problem

Before Phase 0, `templates/` mixed three different things in one folder and one
8 KB JSON file:

1. **Assets** that are scanned as entities: `templates/universe/`,
   `templates/character/`.
2. **Default prompt inserts** the code loads and injects into prompts
   (party/universe instructions, image textgen, grouping delimiters, message
   wrappers).
3. **Active configuration**: values the server reads as settings (listen/port,
   companion, compression, scroll budget/cache).

Nobody can tell at a glance which keys are safe to edit, which are code
contracts, and which are layered defaults. Splitting them makes ownership
explicit and gives deployments a place to override configuration without
touching prompt text.

## Target layout

```
defaults/
  defines/            # default inserts: prompt text + formatting contracts
    instructions.json # party_generation, universe_generation, image
    formatting.json   # instruct_grouping delimiters, party_prefix/suffix
  configs/            # active variables: runtime settings with shipped values
    app.json          # listen/port, companion, compression
    scroll.json       # user.scroll (turn grouping, cache, lore, budget)
  universe/           # scanned universe cards (unchanged content)
  character/          # scanned character templates (unchanged content)
```

`templates/` disappears. Runtime databases stay in the existing `data/`
directory (`-data`), which is deliberately **not** part of this tree.

### Classification rule

- **defines/** = text the server *inserts* into prompts or formats messages
  with. Changing it changes model behavior, not server behavior.
- **configs/** = values the server *reads as settings*. Changing them changes
  limits, endpoints, or lifecycle.

| Key | Side | Why |
|---|---|---|
| `app.listen`, `app.port` | configs | runtime endpoint |
| `app.companion.*` | configs | runtime process |
| `app.compression.*` | configs | limits/rates/models |
| `user.scroll.*` | configs | budget, cache, grouping |
| `user.instruct_grouping.*` | defines | prompt delimiters |
| `user.party_prefix` / `party_suffix` | defines | history post formatting |
| `user.party_generation.*` | defines | prompt inserts |
| `user.universe_generation.*` | defines | prompt inserts + pacing |
| `user.image.*` | defines | textgen/prompt templates |

Both sides decode into the same `defaults.Defaults` struct, so the runtime
never cares which file a value came from.

## Phases

### Phase 0 — rename + split (landed)

- `templates/` → `defaults/`; `templates/defaults.json` removed.
- `defaults/defines/*.json` + `defaults/configs/*.json` hold partial
  `Defaults`-shaped documents; `defaults.LoadDir` deep-merges every file
  (`defines` first, then `configs`, alphabetical within each) and decodes once.
- `defaults.Load(path)` accepts a directory (new) or a single JSONC file
  (tests/back-compat helper); a missing path still boots on built-in fallbacks.
- `defaults.Path()` resolves `<exe>/defaults`, then `./defaults`,
  `../defaults`; `-defaults` / `CHRONICLES_DEFAULTS` take the directory.
- Universe/character roots and build/e2e scripts move to `defaults/`.
- No schema or profile-config change: `user.config.*` keys are untouched.

### Phase 1 — validation and provenance (landed)

- Strict decode for shipped `defaults/` files: unknown keys (and type
  mismatches) fail startup with the file and dotted key, e.g.
  `configs/app.json: unknown key "app.listn"`; profile/chat overrides stay
  lenient. The legacy single-file loader stays lenient for fixtures.
- `GET /defaults` carries a `sources` map (dotted group/key → the file that
  last set it: `defines/...`, `configs/...`, `override/...`) so screens can
  label field defaults; `state/defaults.ts` exposes `defaultsSource()` for the
  nearest labeled ancestor.
- `docs/generated/defaults.md` is the generated key reference (key, type,
  source, effective value) produced through the real loader.
- Tests: merge order, unknown-key/type failure, missing-section fallbacks,
  override layering and rejection, provenance, and a golden snapshot of the
  effective config (app + scroll).

### Phase 2 - make defines immutable, configs layered (override landed)

- Defines are read-only at runtime by contract: no write route touches them;
  the UI shows them as reference text (copy to profile config if a user wants
  to change behavior).
- Configs gain the full override chain in one place: shipped config, then the
  optional deployment override directory, then profile `user.config`, then the
  chat sparse patch; profile/chat visibility is tracked separately.
- Deployment override directory: `<data>/defaults/configs/*.json` is merged
  after the shipped configs by `defaults.LoadWithOverride`, so a packaged
  install can tune limits without editing the package. Override files are
  strict and may only set `app.*` and `user.scroll.*`; a defines group is
  rejected. The override directory lives in the data directory, so backups and
  restores carry it.

### Phase 3 — assets stay data, not defaults

- Keep universe/character folders under `defaults/` as read-only assets.
- Private universes/characters already live under `<data>/users/<id>/`; no
  change. Bundles keep carrying their own folders.

### Phase 4 — cleanup

- Remove the legacy single-file loader path once tests own fixtures.
- Update `docs/deploy.md`/`readme.md` with the final tree and override rules.
- Consider `CHRONICLES_DEFAULTS_DIR` naming once `-defaults` has shipped for a
  release (it now names a directory, which the flag help states).

## Non-goals

- Not a plugin system: defines are not scripts and stay declarative.
- Not a config reset UI; profiles keep owning their overrides.
- No migration of existing profile config keys; only the shipped tree moves.

## Related

- Defaults loader: `server/src/defaults/` (`load.go`, `types.go`, `merge.go`).
- Templates roots: `universe.DefaultRoot`, `character.DefaultRoot`.
- Packaging: `scripts/build.ps1` / `build.sh`, `scripts/e2e/run.*`.
