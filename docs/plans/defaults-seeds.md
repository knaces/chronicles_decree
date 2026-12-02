# Defaults, seeds, and config materialization

Open work for D-138. Owners: `server/src/seed/`, `server/src/defaults/`, `server/src/user/`, `server/src/httpapi/seed_routes.go`, `webui/app/src/state/seeds.ts`, and the `/defaults` mounts in `server/src/httpapi/`.

## D-138 - defines materialization

- Shipped `defaults/defines` prompt text becomes visible default values in the owning config at creation: image connections/profiles, party/universe prompts, promptbook presets, grouping delimiters, and similar.
- Users see and edit actual text and can reset to the shipped default.
- Current behavior is read-time fallback/placeholder: a connection form shows an empty field with the default as a placeholder, and a stored snapshot stops following later default edits.
- Needs a provenance/reset policy, create-path seeding (UI and/or server), per-field reset, migration/backfill for existing snapshots, and docs.
- Keep the current fallback/placeholder behavior until the policy lands.
