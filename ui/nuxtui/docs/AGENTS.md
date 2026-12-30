# Nuxt UI project docs (`ui/nuxtui/`)

Design and behavior contracts for the primary Nuxt UI project (theme id `nuxtui`, served at `/nuxtui/`).
- [functional-spec.md](functional-spec.md) - behavior contracts by surface (library-agnostic).
- [composer.md](composer.md) - the message box: choices, reading aloud, drafting, dictation, slash menu, sending and stopping.
- [connections-page.md](connections-page.md) - the Connections page: API and connection editors, generation settings, profile defaults.
- [connection-list.md](connection-list.md) - the quick list that moves a chat between connections.
- [information-architecture.md](information-architecture.md) - destinations, routes, shell chrome layers, surface registry/hosts.
- [surface-composition.md](surface-composition.md) - per-surface region composition, ownership/duplication matrix, placement audit.
- [design-system.md](design-system.md) - Nuxt UI + Tailwind v4 visual/interaction system, tokens, component rules, responsive/a11y.
- [design-rules.md](design-rules.md) - general UI practice rules (fluid layout, hierarchy/grouping, state persistence, low-latency interaction).
- [blueprint.md](blueprint.md) - implementation architecture: stack, layers, sync host/outbox/contracts, tooling/tests, banned patterns.
- [guide.md](guide.md) - the in-app guide: how to write a topic, links into the app, where it opens.
- [compression.md](compression.md) - browser ONNX compression runtime and claim wiring (worker protocol, model manifest, health, parity gate).
- [nuxtui.md](nuxtui.md), [nuxtui-i-z.md](nuxtui-i-z.md) - installed Nuxt UI component index (A-H, I-Z).

Standards (skeleton, line budgets, ASCII, present tense): [../../../docs/AGENTS.md](../../../docs/AGENTS.md).
Server contracts live in [../../../server/docs/index.md](../../../server/docs/index.md); link, never duplicate.
UI-project convention: [../../AGENTS.md](../../AGENTS.md).
