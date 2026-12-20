# Nuxt UI Phase 8 - Cutover (explicit user sign-off gate)

Executable spec for Phase 8 of [nuxtui-rebuild.md](nuxtui-rebuild.md). Runs only after Phase 7 audit + [nuxtui-remediation-2.md](nuxtui-remediation-2.md) gate (R1-R8 + recorded real-server smoke run) + explicit user sign-off. Until this phase `ui/default` stays the default at `/` and untouched.

## Steps
1. Root `scripts/build.*` + packaging build/package the theme folder (`themes/nuxtui/`).
2. Default theme config decision at the gate: `nuxtui` served at `/` vs keeping `default` - user decides; config change is one owner (server static host config).
3. Update root `AGENTS.md`, `docs/layout.md`, `ui/AGENTS.md`, routing docs; default project status (retain sibling or archive per user decision).
4. Verify release build + package smoke (build with UI_BASE per chosen config, serve, minimal smoke).
5. Changelog + plan archive: remove from `PLAN.md` Active, move `nuxtui-rebuild.md` + phase specs to `docs/archive/plans/`.

## Invariants
- No compatibility shims or legacy paths (pre-1.0 rule): cutover changes the shape, does not bridge it.
- `ui/default` is never modified as part of cutover; if archived, it moves as a whole.
