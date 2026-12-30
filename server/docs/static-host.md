# Static UI host (theme folders)

**Purpose.** A generic static file host for built UI theme folders: each is served at `/<theme>/...` with direct file access and standard index resolution, and the bare address leads to the one the account chose. The server knows folder names and generic file rules, never UI routes, frameworks, or implementation.

## Rules

- **Themes root:** server config points at one directory containing theme folders (packaged as `themes/<theme>/`). A folder with an `index.html` and a URL-safe name is an installed UI, found by reading the directory at each use: a copied folder counts at once, without a restart. The shipped one (`nuxtui`, named only in `cmd/chronicles`) is always available.
- **One address per UI:** `/<theme>/...` serves that folder and nothing else; no UI is served at `/`. So a UI has the same address whoever opens it, a bookmark stays in its UI, and `/nuxtui/` opens the shipped one whatever is chosen: the way out of a broken UI.
- **The bare address leads to a UI:** an HTML navigation outside every theme folder gets a 302 to the same path and query under the landing UI. The target lies in an existing folder, where nothing redirects, so it cannot loop.
  - Signed in: the account's own choice.
  - Not signed in: the start UI, with `landing=1` added to the query. The UI takes the mark off, and after the login it goes on to the account's own UI (`landing` of `GET /uis`). A UI opened at its own address has no mark and stays.
- **Choice:** `account.ui` holds the choice of an account (`PUT /account/ui`), so every UI can offer it through the API. Empty means the start UI.
  - `ui.start` (system config) shows the login page and is copied into a new account. `-default-theme` / `CHRONICLES_DEFAULT_THEME` replaces it, and `GET /uis` says so (`start_fixed`).
  - `ui.hidden` takes UIs off the choice for accounts. It does not close their address: the files hold nothing secret, and access is decided by the API.
  - A single account has the server to itself: its choice is also written to `ui.start`, and `ui.hidden` is cleared and ignored.
- **Unusable folders:** a UI whose entry page asks for files of another address (`address`: built for a folder of another name), or whose name is a first segment of the API (`name`), cannot be chosen; administrators see the reason.
- **API first:** unknown API paths, wrong-method API requests, and served static-asset/unsafe requests keep JSON error behavior. Browser HTML navigations (GET/HEAD, non-asset path, Accept explicitly accepting `text/html` with q>0) go to the static host before API route lookup, so opening a UI page whose path shares an API segment works.
- **Direct file access + index:** request paths map directly to files under the theme folder; GET/HEAD only (others 405); reject traversal (`.`, `..`, backslash, NUL); no directory listings; a missing themes root returns a clear non-200 message naming the path.
- **Optional generic HTML fallback:** when enabled, a non-asset navigation request accepting `text/html` serves the theme's root `index.html`; a non-asset path is any path whose final segment has no served static-file extension (`.html`, `.js`, `.css`, `.json`, `.map`, worker, image, font, `.ico`, `.wasm`, `.txt`, `.xml`, `.webmanifest`) and is not under `assets/`, so dotted route ids such as `chat.party` fall back normally. A missing asset returns 404 and never the index. Static-only mode disables fallback. No UI route table is known.
- **Assets are real files:** scripts, modules, workers, and metadata are served at their real same-origin paths with correct MIME types; never inlined or rewritten (no blob/data URL). A UI is therefore built for the address `/<theme>/`.
- **Cache:** `index.html` and unhashed metadata are `no-cache`; the worker entry `assets/worker.js` is always `no-cache` so browsers revalidate it across builds; hashed assets (hash >= 8 chars under assets) are `public, max-age=31536000, immutable`; everything else is `no-cache`. `no-cache` files carry a content-hash `ETag` and no `Last-Modified`, so revalidation follows the bytes even when a replaced bundle has older file dates. The redirect is `no-store`. HEAD mirrors GET.
- **No auth on static files:** loading a shell needs no session; API calls authenticate independently.

## Ownership

| Concern | Owner | Rule |
|---|---|---|
| Static mapping, list of folders, index, optional fallback, cache headers | `statichost` | generic; no UI project/framework/route knowledge |
| Landing, redirect, choice of an account | `httpapi/ui_routes.go` | reads the folders, `ui.*` settings and `account.ui` |
| Build outputs | UI projects (`ui/<theme>/` builds) collected under the themes root | installers and updates replace the shipped folder only |
| API routing precedence | httpapi router | API requests resolve API routes first (405 before static) |
| Security headers | edge middleware | applied to static responses too |
| Data a UI keeps in the browser | each UI | all UIs share one origin, so each names its storage and workers after its folder ([blueprint](../../ui/nuxtui/docs/blueprint.md)) |

## Invariants

- The shipped UI is always choosable and always at its own address.
- Assets/workers/JSON never receive `index.html`; HTML navigation never receives a missing static asset; traversal/listings impossible.
- Adding, changing or removing a UI is a folder change, not a server code change; nothing outside the themes root is served.
- UIs share only the API contract (`/capabilities` etc.).

## Failure modes

- Chosen UI gone, unusable or hidden -> the shipped UI opens and says so (`chosen` and `landing` of `GET /uis` differ). The choice stays stored, so putting the folder back is enough.
- Start UI (setting or start option) gone or unusable -> the shipped UI takes its place.
- Settings unreadable -> the shipped UI, with a line in the log.
- No usable UI at all, or missing themes root -> non-200 explanatory response naming the path; the API still runs.
- Missing served assets -> 404 in their theme; the server never substitutes content.
- Traversal attempt -> 400/404 rejection.

## Future hooks

- UIs from others are installed by copying a folder. There is no upload in the browser: a UI can do everything its user can, so installing one is a step on the server's own disk.
- Version/feature handshake is the API `/capabilities` contract, not a static metadata file.

Guide for people: [own-ui](../../docs/own-ui.md).
