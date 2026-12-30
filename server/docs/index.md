# Server design index

Cross-cutting: [../../docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md) | [glossary](../../docs/glossary.md) | [design principles](../../docs/DESIGN.md) | [verification](../../docs/verification.md)

| Page | Aspect |
|---|---|
| [storage.md](storage.md) | SQLite tiers, handles, transactions, backups, owners |
| [configuration.md](configuration.md) | Scope chain, owner per key, sparse merge, seeds/provenance |
| [security.md](security.md) | Accounts, sessions, spaces, secrets, admin |
| [home-access.md](home-access.md) | HTTPS for other devices: own name, certificate, Tailscale |
| [providers.md](providers.md) | Protocol registry, transport, connections, tokenizer, models |
| [provider-presets.md](provider-presets.md) | Providers offered in the API editor, their addresses and sources |
| [chatgpt-plan.md](chatgpt-plan.md) | Chats paid by a ChatGPT plan: sign-in, tokens, what the plan takes |
| [picture-programs.md](picture-programs.md) | Pictures from programs the user runs: Automatic1111 family, ComfyUI and its workflows, SwarmUI, KoboldCpp |
| [usage.md](usage.md) | Per-call usage ledger, timing, cost, sent requests |
| [problem-report.md](problem-report.md) | Report of a failure to share: what it holds, what is always left out |
| [prompting.md](prompting.md) | Prompt building in plain words: layout top to bottom, first build, normal turn, rebuild; start here |
| [prompting-blocks.md](prompting-blocks.md) | Prompt pipeline, contributors, scopes, profiles, macros/regex, main slot |
| [prompting-cache.md](prompting-cache.md) | Scroll engine entries, profiles, scope IDs, prefix/prompt-cache keys, response chains |
| [prompting-scroll.md](prompting-scroll.md) | Budgets, rebuilds, invalidation, compression, tokenizer |
| [prompting-examples.md](prompting-examples.md) | Example messages: how long they stay (once, always, periodic) and where they stand |
| [cache-keepalive.md](cache-keepalive.md) | Provider cache warm calls: reference profiles, economics, presence, keeper dispatch |
| [prompting-lore.md](prompting-lore.md) | Lore entries, triggers, surfaces, recursion, placement |
| [chat-lorebook.md](chat-lorebook.md) | The one lorebook of a chat, starred entries, changes to shared entries for one chat |
| [lore-budgets.md](lore-budgets.md) | Lore ceiling, selection by priority, living appends, trim order |
| [actions.md](actions.md) | Command system, action tags, response transforms |
| [rewording.md](rewording.md) | A second model writes a finished reply again |
| [online-file.md](online-file.md) | Tried models and newest release, read from the public repository |
| [chat.md](chat.md) | Chat log, turns, overlay, candidates, operations, guards, LLM loop |
| [chat-styles.md](chat-styles.md) | Narrative and Free-form party: how they differ, what makes a universe suit one or both, shipped universes |
| [party-chat.md](party-chat.md) | Free-form party: a chat of equals, turn order, pace and pause, the world's turns |
| [party.md](party.md) | Party roster, triggers, response modes, stages, reactions, positions |
| [character-parts.md](character-parts.md) | Instructions, rules and stored values of characters: whose messages, in which order, whose values |
| [card-format.md](card-format.md) | Card files by hand: commented examples of every field, storage commands, a worked inventory |
| [card-pictures.md](card-pictures.md) | Cards that bring their pictures: the .zip, tags from file names, a worked example |
| [extensions.md](extensions.md) | Card extension definitions, extension-store chat data, command extraction, transient prompt injection, display |
| [chat-reply.md](chat-reply.md) | Reply pipeline, stream gate, settlement, stop |
| [generation.md](generation.md) | Job model, queues, pools, limits, streams, idempotency |
| [streaming.md](streaming.md) | Modern HTTP streaming contract, events, resume, cancel |
| [guided.md](guided.md) | Guided scopes, templates/schemas, validation, stepper |
| [images-media.md](images-media.md) | Image rows, pipeline, variants, media store, galleries |
| [media-limit.md](media-limit.md) | How much space the media files of a profile may take: what counts, where it is checked |
| [command-expressions.md](command-expressions.md) | Math, comparison, conditions, and stored state in commands and post instructions |
| [expressions.md](expressions.md) | Pictures for the feeling of a reply: gallery tags, choosing, command |
| [backgrounds.md](backgrounds.md) | Pictures behind the messages: `/background`, `/scene`, finding a place, making one |
| [choices.md](choices.md) | Answers offered as buttons under a reply: tag, command, preset |
| [music.md](music.md) | Music behind a chat: tracks, moods, categories, `/music`, what plays |
| [speech.md](speech.md) | Reading replies aloud: connections, parts, voices, stored audio |
| [libraries-sharing.md](libraries-sharing.md) | Entities, identity, import decision contract, bundles |
| [defaults-seed.md](defaults-seed.md) | Shipped content, seeding, provenance, reset |
| [http-api.md](http-api.md) | HTTP edge, routing, decode, errors, resource families |
| [static-host.md](static-host.md) | Static UI hosting, SPA fallback, caching, worker files |
| [ui-datastore.md](ui-datastore.md) | Generic UI-state rows, revisions, caps, change feed |
| [companion.md](companion.md) | Sidecar supervision and compression service |
| [tooling.md](tooling.md) | Scripts, docs generation, packaging, versioning |
