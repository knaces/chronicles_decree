# Defaults

Shipped JSON/JSONC content owned by the server: prompt templates, system defaults, seed universes/scenarios/characters/lorebooks, settings catalogs. Layout: `configs/` (strict catalogs), `defines/` (optional prompt/guided definitions), `universes/`, `characters/`, and `lorebooks/` (strict template catalogs, imported by choice; pictures in a folder `<card>/media/` beside a card). `universe.jsonc`, `character.jsonc`, `character-condition.jsonc`, `universe-rp-stats.jsonc`, `universe-custom-layout.jsonc`, and `universe-pictures.jsonc` beside them are commented files for people ([card-format](../docs/card-format.md)); the server never loads them. `universe-pictures.zip` is that card packed with the folder `universe-pictures/`; docsgen writes it.

- Strict content: unknown keys or broken templates fail startup; no silent fallbacks.
- Schema, catalog, and seed flow: [ddecr_storage.19](../../.chronicles_code/designs/ddecr_storage.md)
- Runtime layout: packaged next to the server binary as `defaults/` and resolved via `-defaults` / `CHRONICLES_DEFAULTS`.
