# Public image links (D-113)

**Purpose.** Share one picture by link with someone who has no account. Useful only when the server is reachable from outside, so this comes last.

## Decisions

- **A link is a capability:** `GET /public/media/{token}` with 256 random bits. The profile database stores only the token's hash, the media reference, an optional expiry, and the creation time.
- **Off until an administrator allows it** (`sharing.public_links`), because it is the only route that serves profile content without a session.
- **Served bytes only:** no chat, prompt, file name, or owner. Headers: `nosniff`, `noindex`, no referrer, short public cache so revoking works soon. An unknown, expired, and revoked token look the same (404).
- **Lifetime:** deleting the picture, chat, or account removes its links. An in-place regenerate revokes them, since the viewer was promised the old picture.
- **Limits:** requests per address are throttled with the limiter that guards sign-in.

## Phases

1. Table, manager in the media package, routes to create, list, and revoke, admin switch, tests for every 404 case.
2. UI: copy link, list of active links, revoke.
