# Defaults, seeds, and config materialization

Open work for D-143, D-138, and D-151. Owners: `server/src/seed/`, `server/src/defaults/`, `server/src/user/`, `server/src/httpapi/seed_routes.go`, `webui/app/src/state/seeds.ts`, and the `/defaults` mounts in `server/src/httpapi/`.

## D-143 - seed-update notification

- Prompt once per shipped version when `seed.Status.Outdated` is true; guided templates are the first consumer.
- `GET /profile/seeds` exposes `source_version`, `outdated`, and `fields`; `POST /profile/seeds/reimport` resets selected ids and distinguishes `accept` from `skip`. `state/seeds.ts` has `seedSummary`, `seedStatusText`, and `reimportSeeds` but no UI consumer.
- Deliver a banner or dialog with a seeded-vs-current diff and a per-profile accept/skip record for that version.
- The current `skip` mode is report-only; add a persistent skip record so the same shipped version is not prompted again.
- Decide whether the skip record lives in `user.config` or the seed table; do not add a parallel seed store.
- Tests cover accept, persistent skip, and an unset skip record staying unset.

## D-138 - defines materialization

- Shipped `defaults/defines` prompt text becomes visible default values in the owning config at creation: image connections/profiles, party/universe prompts, promptbook presets, grouping delimiters, and similar.
- Users see and edit actual text and can reset to the shipped default.
- Current behavior is read-time fallback/placeholder: a connection form shows an empty field with the default as a placeholder, and a stored snapshot stops following later default edits.
- Needs a provenance/reset policy, create-path seeding (UI and/or server), per-field reset, migration/backfill for existing snapshots, and docs.
- Keep the current fallback/placeholder behavior until the policy lands.

## D-151 - `/defaults` dead wiring

- Production `MountGlobal` serves app-level defaults; the space/profile handler is unreachable outside `Mount`.
- Delete the duplicate handler/mount and add a production routing test.
- The WebUI already uses one `loadDefaults` cache (`webui/app/src/state/defaults.ts`).
