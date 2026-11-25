# Subsystems (Tier 2)

Focused current-state references. One page per subsystem: what owns it, its
invariants, its failure modes, and the symbols to read. Tier 1 is
[../../ARCHITECTURE.md](../../ARCHITECTURE.md); machine facts are
[../generated/](../generated/).

**Read policy.** These pages are the implementation reference. `docs/archive/`
is history and is never read unless the user asks for it. When behavior
changes, edit the owning page in place; do not append an update section.

**Status legend**

- `current` — checked against the code; the page names the owning symbols.
- `unverified extraction` — moved out of `AGENTS.md` on 2026-11-24 so it left the
  mandatory per-session context. Structure and vocabulary are right; individual
  claims still need a code pass. Treat a specific claim as a lead, not a fact.
- `planned` — page does not exist yet; the owner is recorded here.

## Pages

| Page | Status | Owns | Owning code |
|---|---|---|---|
| [data.md](data.md) | unverified extraction | SQLite tiers, handle lifecycle, schema versions, migrations, backup/restore | `server/src/storage`, `server/src/space` |
| [providers.md](providers.md) | unverified extraction | API rows, connections, protocol registry, transport, model catalogs, tokenizer, secrets | `server/src/api`, `server/src/tokenizer`, `server/src/secrets`, `server/src/modelinfo` |
| [chat.md](chat.md) | unverified extraction | Sessions, turns, turn groups/drafts, branch, search, settings layering, commands, reply pipeline, locking | `server/src/chat`, `server/src/chatsettings` |
| [prompting.md](prompting.md) | unverified extraction | Scroll assembly and budget, lore insertion, macros, regex, compression, reply-block actions | `server/src/scroll`, `server/src/regex`, `server/src/macros`, `server/src/compressor`, `server/src/action` |
| [generation.md](generation.md) | unverified extraction | Job kinds, scheduling, adaptive pools, retries, SSE job events, image generation, textgen | `server/src/chat/jobs*.go`, `server/src/chat/pools.go`, `server/src/image`, `server/src/media` |
| [libraries.md](libraries.md) | unverified extraction | Universe cards, character sheets, lorebook homes/engine, promptbook, quick replies, entity galleries, sharing/naming | `server/src/universe`, `server/src/character`, `server/src/lorebooks`, `server/src/lorebookmgr`, `server/src/promptbook`, `server/src/quickreplies`, `server/src/imageasset`, `server/src/library`, `server/src/identity` |
| [http.md](http.md) | unverified extraction | Mount/deps, route families, decode/write shape, error codes, middleware, SSE transports | `server/src/httpapi`, `server/src/apperr` |
| [security.md](security.md) | unverified extraction | Auth modes, accounts, session families/rotation, attestation/step-up, spaces, admin, keys in backups | `server/src/auth`, `server/src/bootstrap`, `server/src/space` |
| [ui.md](ui.md) | unverified extraction | Shell, state modules, API client, component catalog, tokens/theming, menus, mobile, prompt commands, PWA | `webui/app/src` |
| [configuration.md](configuration.md) | current (C0-C6) | Scope model, owner matrix, resolution chains, materialized seeds, second owners, dead keys | `server/src/defaults`, `server/src/user`, `server/src/chatsettings`, `server/src/space`, `defaults/` |

`configuration.md` reflects the completed Plan 1 C0-C6: the seed store,
provenance/outdated state, effective values, and UI provenance are live, and the
page describes shipped behavior rather than a target contract.

## Existing curated docs

These stay alongside the subsystem pages and are linked, not duplicated:

| Doc | Relationship |
|---|---|
| [../scrollcache.md](../scrollcache.md) | Detailed Scroll semantics; `prompting.md` links here instead of restating |
| [../ui-components.md](../ui-components.md) | Component catalog and authoring rules; `ui.md` links here |
| [../theming.md](../theming.md) | Token pipeline and shadow-DOM rules |
| [../database.md](../database.md) | Older storage narrative; fold into `data.md` at its verification pass |
| [../systems.md](../systems.md) | Older cross-subsystem narrative; the remaining unique parts migrate into these pages |
| [../routing.md](../routing.md) | HTTP + frontend routing detail; `http.md` links here |
| [../auth.md](../auth.md) | Auth design narrative; `security.md` links here |
| [../testing.md](../testing.md), [../performance.md](../performance.md) | Operational detail, outside the tiers |
| [../sharing.md](../sharing.md), [../deploy.md](../deploy.md) | Guides |
| [../versioning.md](../versioning.md) | Build, schema, sharing-format, and API version rules |

## Verification pass (one page at a time)

1. Compare each section with `go doc`, `docs/generated/packages.md`,
   `docs/generated/routes.md`, `docs/generated/database.md`,
   `docs/generated/defaults.md`, and the named symbols.
2. Rewrite it as invariants + flows + failure modes + a code map; drop narration
   that only describes file layout.
3. Replace the banner with `**Status:** current (verified <date>)`.
4. Fix the cross-links in [../../ARCHITECTURE.md](../../ARCHITECTURE.md) and
   this index.
