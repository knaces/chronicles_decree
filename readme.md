# Chronicles Decree

Chronicles Decree is a long-form narrative scenario chat system for single-user or multi-user servers.
It pairs a Go backend and a Lit web interface with SQLite storage, so a story can grow for months without losing its footing or rebuilding the whole prompt every turn.

## What it does

- **One card, many scales.** A universe card holds the base instruction anchor, selectable scenarios, greeting variants, lorebooks, and an optional cast. The same shape supports a single character, a single scene, or a whole world.
- **Context that lasts.** ScrollCache keeps a stable prompt prefix, appends new turns and triggered lore to an open margin, and rebuilds only when the margin or an invalidation rule requires it.
- **Compression with fallbacks.** Older history can be compressed in the browser or by the optional companion sidecar; summaries and verbatim text keep older turns usable when compression is not available.
- **Connections are independent.** The main narrator, party members, compression, guided generation, and image work can each use a different provider, model, and generation profile.
- **Story tools built in.** Lorebooks, a per-chat party roster, image generation, branching, ranked history search, sharing bundles, guided card creation, and a payload inspector share one data model.
- **Local by default.** The server writes SQLite; the browser holds no database copy. Multi-user mode adds accounts, sessions, invitations, profile spaces, and admin controls.

## Shape

```text
browser (Lit SPA)
  |  REST + SSE
  v
Go server  --->  provider APIs (chat, images, models)
  |              \-> optional local compression companion
  v
SQLite: system DB + one profile DB per account + one DB per chat
```

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): topology, invariants, and the subsystem index.
- [docs/subsystems/](docs/subsystems/): current contracts for data, providers, chat, prompting, generation, libraries, UI, and security.
- [docs/generated/](docs/generated/): machine facts such as routes, schema, defaults, tests, and components.

## License

PolyForm Noncommercial License 1.0.0 for this project's code.
Incorporated third-party components keep their original licenses, including react-mosaic and BlueprintJS under the Apache License 2.0.
