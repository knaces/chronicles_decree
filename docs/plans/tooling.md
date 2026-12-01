# Tooling and generated docs

Open work for D-010 and D-015. Owners: `scripts/e2e/`, `server/cmd/docsgen/`, and `docs/generated/`.

## D-010 - blocking E2E CI

- Pin a browser image/runner so the existing advisory E2E job (landing/menus/settings/universe plus reply) can gate PRs.
- The harness has been stable for several releases; the job is manual/tag-only today.

## D-015 - response shapes in generated docs

- Extend `docs/generated/api-requests.md` from request bodies to per-handler response types/annotations.
- Request docs already decode types and exported fields by joining `route(...)` handlers, including inline structs.
- Response shapes need per-handler return-type analysis or annotations; add them when API consumers need field-level response reference.
