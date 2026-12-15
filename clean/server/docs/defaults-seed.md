# Defaults and seeding

**Purpose.** Ship the content the server runs on (prompt definitions, guided templates/schemas, runtime config defaults, template catalogs) and materialize it into profile config with provenance, so updates never clobber user edits and every value has an origin.

## Shipped content

- Layout under `defaults/`: prompt definitions (`defines/`: prompt text, guided templates/schemas), runtime config catalogs (`configs/`: app, profile, scroll), and import/template catalogs (universes, characters).
- JSONC syntax is lenient (comments, trailing commas, text blocks); schema validation is strict: unknown keys, wrong types, empty or missing guided templates fail startup naming file and dotted key. No built-in Go fallback copy; a missing defaults directory is an error.
- Deployment overrides merge after shipped configs and are restricted to declared namespaces; prompt/define files are shipped-only.

## Seeding

- One seed manager owns all seed units: profile domains (party, image, history, generation), scroll, browser compression knobs, prompt units.
- `ApplyMissing` writes only leaves absent from profile config; reruns are idempotent and never overwrite edited leaves.
- Provenance per leaf: status (`seeded|edited|missing`), source version, leaf hash (normalizing line endings/trailing spaces). Catalog version = hash of unit ids and versions.
- Skip: a catalog-hash marker suppresses update prompts for that version; only the explicit skip action writes it.
- Reimport/reset: reimport validates selected unit/leaf ids and resets only those leaves (object subtrees delete profile-only keys via null); profile reset clears content, provenance, and UI-state rows, re-applies missing seeds, and keeps/clears connections and secrets only by explicit flag.
- Prompt updates never silently overwrite edited leaves; outdated units are listed until the user updates or resets them.

## Reads

- `GET /defaults`: shipped view with sources/provenance; never profile overrides.
- `GET /profile/effective`: effective profile values (config resolver).
- Seed/reset operations are explicit routes; startup applies missing seeds idempotently through the profile bootstrap manager.

## Ownership

| Concern | Owner | Rule |
|---|---|---|
| Load and validate shipped content | defaults manager | strict, source-labeled |
| Apply, diff, reset, skip seeds | seed manager | only writer of seed markers and provenance |
| Profile config values | profile-config manager | seed manager requests patches through it |
| Guided template/schema defaults | defaults (guided) | resolved by guided manager with profile overrides |

## Invariants

- Shipped content is validated at startup; malformed content prevents boot with the exact file/key.
- ApplyMissing never overwrites edited values; reimport touches only selected leaves.
- One seed mechanism and one provenance store; no hidden marker keys in user config.
- Defaults reads are pure; seed and reset operations are explicit and auditable.

## Failure modes

- Missing/invalid defaults or template -> startup failure with file/key.
- Partial write during seed -> per-step transactions; the next open re-applies missing leaves.
- Unknown unit/leaf id in reimport -> 400 with nothing changed.
- Reset failure -> error reported; state remains consistent with its transaction boundary.

## Future hooks

- **D-170:** server compression policy moves to system config/seed; profile seed carries browser knobs only; profile server fields rejected.
- New domains register seed units and provenance without new marker keys.
- **D-106** template catalogs and **D-121/D-038** bundles use library formats.

## Dropped legacy

- Second seed path (space-open preset markers for regex/promptbook); marker keys (`defaults_imported`, `defaults_seeded`, ...); legacy lenient single-file defaults and snapshot conversions; legacy compression/scroll migrations; `templates/` naming drift; Go fallback prompt copies.
