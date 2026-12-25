# Static UI host (theme folders)

**Purpose.** A generic static file host for built UI theme folders: serve the configured default theme at `/` and additional themes at `/<theme>/...` with direct file access and standard index resolution. This is the only UI-related manager the server documents or knows: no UI project names, routes, frameworks, themes state, or implementation.

## Rules

- **Themes root:** server config points at one directory containing theme folders (packaged as `themes/<theme>/`; one is the configured default/primary included with the server). A theme folder name is an opaque URL-safe id; the server never reads manifests, project metadata, or route tables.
- **Routing:**
  - `/` and unmatched normal paths serve the default theme (with its index resolution and optional HTML fallback).
  - `/<theme>/...` serves that theme folder when the first path segment matches an existing theme directory; a theme directory path resolves its `index.html`.
  - API requests win over theme paths: unknown API paths, wrong-method API requests, and served static-asset/unsafe requests keep JSON error behavior. Browser HTML navigations (GET/HEAD, non-asset path, Accept explicitly accepting `text/html` with q>0) delegate to the static host before API route lookup, so direct navigation to a path matching or sharing an API segment serves the theme index when fallback is enabled.
- **Direct file access + index:** request paths map directly to files under the selected theme root; GET/HEAD only (others 405); reject traversal (`.`, `..`, backslash, NUL); no directory listings; missing themes root or default returns a clear non-200 message naming the path.
- **Optional generic HTML fallback:** when enabled, a non-asset navigation request accepting `text/html` serves the selected theme's root `index.html`; a non-asset path is any path whose final segment has no served static-file extension (`.html`, `.js`, `.css`, `.json`, `.map`, worker, image, font, `.ico`, `.wasm`, `.txt`, `.xml`, `.webmanifest`) and is not under `assets/`, so dotted route ids such as `chat.party` fall back normally. Any missing asset with a served static extension or under `assets/` returns 404 and never index. Static-only mode disables fallback. No UI route table is known.
- **Assets are real files:** scripts, modules, workers, and metadata are served at their real same-origin paths under the theme base with correct MIME types; never inlined or rewritten (no blob/data URL). The UI project's router/asset base matches its serving base (`/` or `/<theme>/`).
- **Cache:** per-theme `index.html` and unhashed metadata are `no-cache`; the deterministic worker entry `assets/worker.js` (under any theme slot) is always `no-cache` so browsers revalidate it across builds instead of reusing a cached old worker; hashed assets (hash >= 8 chars under assets) are `public, max-age=31536000, immutable`; everything else is `no-cache`. `no-cache` files carry a content-hash `ETag` and no `Last-Modified`, so revalidation follows the bytes even when a replaced bundle has older file dates. HEAD mirrors GET.
- **No auth on static files:** loading a shell needs no session; API calls authenticate independently.

## Ownership

| Concern | Owner | Rule |
|---|---|---|
| Static mapping, theme-prefix resolution, index, optional fallback, cache headers | static host handler | generic; no UI project/framework/route knowledge |
| Build outputs | UI projects (`ui/<theme>/` builds) collected under the themes root | default/primary included with the server; server config only points at root + default id |
| API routing precedence | httpapi router | API requests resolve API routes first (405 before static); browser HTML navigation delegates to static host before lookup |
| Security headers | edge middleware | applied to static responses too |
| UI project design/docs | each UI project (e.g. `ui/nuxtui/`) | separate project; server docs never define its routes, framework, or state implementation |

## Invariants

- The server knows only the configured themes root, default theme id, and generic file/index rules; it never parses UI routes, project names, theme names, or framework behavior.
- `/` and unmatched paths resolve to the default theme; `/<theme>/...` resolves to that theme; assets/workers/JSON never receive `index.html`; HTML navigation never receives a missing static asset (served extension or `assets/`); dotted non-asset navigation routes fall back to the index; traversal/listings impossible.
- Adding or switching a theme is a config/build-folder change, not a server code change; the server never enumerates themes and serves nothing outside the configured root.
- Alternative UIs share only the API contract (`/capabilities` etc.).

## Failure modes

- Missing themes root/default -> non-200 explanatory response naming the path; API still runs.
- Unknown first segment (including one sharing an API prefix) for browser HTML navigation gets the selected theme's index if fallback is enabled, otherwise 404; API Accept requests keep JSON routing/errors; missing served assets return 404 in their theme.
- Corrupt/missing bundled worker or asset -> 404 (the UI project reports its own failure); the server never substitutes content.
- Traversal attempt -> 400/404 rejection.

## Future hooks

- Multiple UI projects may coexist as `ui/<theme>/` siblings; each builds its own theme folder, and adding/switching a theme is dropping/configuring the folder (default at `/`, others at `/<theme>/`).
- Version/feature handshake is the API `/capabilities` contract, not a static metadata file.
- Any theme's workers/assets are ordinary files under its base; hashed names keep immutable caching while URLs stay real and same-origin.
