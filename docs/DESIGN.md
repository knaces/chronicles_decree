# Design principles

## Purpose first

- Every page answers: what is this for, core concepts, who owns what, what must always hold, how it fails, what future work must fit.
- Existing code is reference, not source. Keep a structure only when it serves the purpose and ownership model; otherwise design the owner the system actually needs.
- Straightforward CRUD is implemented once from a standard pattern. Design effort goes to real invariants and flows (prompting, chat/turn flow, jobs/streaming, sync, config, auth, storage).

## Ownership and manager boundaries

- One aggregate, one owning manager; every write goes through it. Repositories are internal to the manager that owns the data; no module reaches around an owner.
- Boundary owners: `storage` is the only package importing `database/sql`; `httpapi` the only HTTP body decoder; `api` the only provider protocol speaker; `scroll` the only owner of prompt order/budgets; the auth/space managers the only owners of profile isolation.
- Lift shared mechanics into an extensible base (registry + handler contract + lifecycle + error mapping) so new families stay thin and declarative.
- One mechanism per concern: notification/invalidation, validation, patch merge, and HTTP error mapping each have exactly one implementation; per-transport codecs are distinct owners rather than duplicates (storage classifies DB errors, `api` parses upstream SSE, `httpapi` frames downstream SSE and maps errors to HTTP, durable-payload decoders live with their owning manager).
- Prerequisites are fixed at the owning layer. Never stub, emulate, or mount a second copy downstream.

## Change discipline

- Pre-1.0: rebuild or reset; do not carry legacy migrations or compatibility shapes. Version bumps make stale data fail loud.
- Root-cause fixes only: no symptom band-aids, no silent error swallowing, no partial migrations.
- When reality contradicts a design page, fix the page in the same change. When a flaw invalidates an upstream design, stop and reconcile before building on it.

## LLM chat is the product

- The product is an LLM roleplay/scenario chat program: features serve long-form card-driven chat (streaming, swipes/regenerate, branch/continue, party, lore/prompt/regex/commands, prefix reuse, multi-window workspace), not a generic CRUD or tool platform.
- Chat is a turn state machine owned by one manager; streams, jobs, and UI views are projections of that state. Prompt order is structural (fixed contributors + scoped blocks), and model/behavior settings live with the connection/profile, not a loose anchor table.
- Prompt assembly is a deterministic pipeline with explicit contributors, budgets, and future seams.
- The server is UI-agnostic: REST + modern HTTP streaming + a generic namespaced UI datastore + a generic static UI host.
- The UI never worries about sync or storage: one specialized layer (SharedWorker + Dexie + Pinia) owns transport, outbox, validation, and reactive read models; components only read models and enqueue intents.
- Reference point is SillyTavern-class roleplay chat (cards, greetings, swipes/regenerate/branch/continue, lorebook/author notes, prompt presets, connection profiles); we keep its product purpose and improve ownership, prefix reuse, and multi-window UX instead of copying its implementation.
- Prefix-first: prompt prefix reuse/cache keys are a first-class invariant of scroll; anything that changes prefix identity (connection switch, prompt/lore/scope edit, party scope) must be explicit, scope-correct, and safe mid-chat.
- Generalized insertion foundation: lorebook entries, character sheet blocks (description/notes/extra entries), and author/starred notes share one insertion spec (text, keywords/triggers, priority/order, surfaces/scope, transient/budget, ignore-budget, recursion) with per-variant defaults and hidden advanced overrides; instruction sets are structural instructions, not entries. `ignore_budget` is the force-into-context flag: high-importance entries are hard inserts exempt from the lore pool, append cap, and lore trimming, always count in `LB`/MCW, and are never silently dropped (MCW overage follows the rebuild/hard-error regimes); starred notes are pins + quick-create scratchpad entries over the same foundation (no arbitrary fixed cap).
- Party model: user and LLM party members are directly supported from character sheets; in a narrative chat LLM members are second-class in turn management (they speak as stages/reactions beside the primary and never open or advance a turn), in a [free-form party](../server/docs/party-chat.md) all are equals; the party roster is chat-owned.
- Fire-and-forget commands: the regex/command system is the flexible deterministic non-blocking automation mechanism (slash commands, quick replies, response regex/action tags, generated commands); provider tool calling is at most a later optional adapter.
- Standard chat ergonomics belong to the product: streaming stays bottom-anchored while at the bottom and releases the lock when the user scrolls up; every surface exposes a clear close/back; light/dark covers the whole canvas; complexity is hidden by default but every setting stays reachable.
- Local-first by default: passwordless single-user setup is the default for local use; multi-user accounts/roles/admin exist for shared hosting, and modes switch both ways under one invariant (at least one active admin always exists).

## Product decisions

Rule, then reason. The linked page owns how it works.

**Prompt**
- Roleplay experience ranks above cache hits. The end of the prompt is rebuilt every turn on purpose, so instructions stay next to the newest message, where models weigh them most ([measurements](plans/prompt-cache-tail.md)).
- A party member's call starts with the story's prefix exactly as it was sent and adds what it needs behind it as a block of its own; a member on another provider, account or model gets a normal build ([layout](../server/docs/prompting-cache.md#the-storys-prefix-in-other-calls)). One scope says who an instruction is for (everyone, the narrator, party members) and in which chat style, for universes, characters and the promptbook alike. Everyone and any style is the default, because general text can be shared by all calls; only what is really for one role is set apart ([words](../server/docs/card-format.md#narrator-and-party)).
- The newest user message is always the last and most recent part of the prompt, after the post instructions. User messages tend to be short, so the instructions still sit close to the end.
- Instructions are a hard requirement and are never cut. Lore is soft: people expect it to be there, but it matters less than the chat. Its cap is a percent of the whole context, because a cap that moves with the instructions would surprise people. The default is low (15%), and lower still for lore added between rebuilds (15% of that), so triggered lore does not use up the turns that could be appended ([prompting-lore](../server/docs/prompting-lore.md)).
- Lore marked "ignore budget" always goes in when it triggers, on top of the lore cap and the mid-chat cap, even if that takes a rebuild. It is meant only for entries the story cannot do without, because its room comes out of the chat history. Priority decides which other lore gets the space that is left; no part of the cap is held back for lore that triggers later.
- The prompt never holds two versions of the same information, because the model may follow the old one. One exception: edited lore that was already sent appends an updated copy with the next message, and older copies stay until the next rebuild, since rebuilding or changing sent text on every edit would cost the cache constantly. The newest copy says that it replaces the earlier ones. Lore switched off or deleted after it was sent forces a rebuild, because the user expects it gone ([prompting-lore](../server/docs/prompting-lore.md)).
- A character's personality and looks belong to its description, so they join the story together and nobody writes them twice. When the AI writes that character, both are repeated near the end of the prompt on purpose, to reinforce them; it is the same current text, not a second version ([lore](../server/docs/prompting-lore.md#variant-defaults)).
- Only chat history is compressed by itself, ahead of time. Instructions, cards and lore are text an author checks, so a lossy rewrite needs their review ([companion](../server/docs/companion.md)). An LLM is an alternative method, off by default, and shortens one turn at a time: summaries of long ranges lose facts and cost money.
- The COT the AI writes before a reply is cheap and says what a turn did, so it stands for old turns, for party members as well. It is asked for only where it is used, and used only where it is clearly shorter than the message; a COT longer than a short reply would cost more and say less ([prompting-scroll](../server/docs/prompting-scroll.md#dividing-the-room)).
- The persona and party names are kept words when a turn is compressed, as a safeguard with no setting of its own.
- Recalled old turns are optional and marked as past with their turn number, so the model does not take them for the present ([prompting-scroll](../server/docs/prompting-scroll.md#recall)).

**Limits and waiting**
- Judge a choice by what the user sees: waiting, limits, errors. The provider sets the hard ceilings.
- The app invents no limits. Calls run in parallel up to the caps the user set; without a cap, the queue backs off when the provider refuses and slowly climbs again ([generation](../server/docs/generation.md)). An unset response size sends no limit, so a reply is never cut by a number nobody chose.
- Staying for some turns and not repeating for some turns belong to lore that comes and goes (transient, or with a chance), because ordinary lore stays in the prompt once sent ([lore](../server/docs/prompting-lore.md#trigger-evaluation)).
- Party members react to the story, not to each other, and once per story turn, because the chat is a narrative and not a chatroom ([party](../server/docs/party.md)).
- A chat of equals is its own type, so the narrative stays as it is. Its turn order is one weight per member (waiting, being named, some chance), because waiting alone lowers whoever just spoke and no further rule is needed. Its brake is one mechanism, a break as long as the reply takes to read, so the user can keep up; Pause lets a reply finish unless the user sets it to cut ([party-chat](../server/docs/party-chat.md)).
- A library entry remembers where it came from and can go back to it. The source is kept beside the entry and never in the card, because a shared card should not say where somebody's copy was found. Going back is always asked for and confirmed, since it drops the user's own changes, and a link is only looked at when the user asks: a card must not change by itself, and the site should not learn when the app is used ([sources](../server/docs/libraries-sharing.md#sources)). A profile file is made of parts because moving to another computer, keeping a copy, and taking over only the settings are one job with a different choice each time; the user asked for keeping settings without the chats (2026-12-27). Its entries are the same files a single export makes, so there is one format to maintain and a card can be taken out by hand ([profile file](../server/docs/libraries-sharing.md#profile-file)).
- One card serves both types: tags recommend and may preselect the style of a new chat, their order says which one a card for both leans to (few cards are clearly one or the other), nothing blocks, since there is no reason a card cannot be used either way ([chat-styles](../server/docs/chat-styles.md)).
- A new connection starts at 64k of context, not at the model's maximum: that covers most roleplay, and models lose track of the middle of a very long context. It is a starting value in plain sight, not a limit ([providers](../server/docs/providers.md)).
- Holding a chat on one upstream provider of a router starts as the router does by itself: on for OpenRouter, off for NanoGPT, where holding it may leave the subscription. A provider the user picks fails loud when it is down unless they choose another, because a silent switch loses the prompt cache ([providers](../server/docs/providers.md)).
- Party members answer in parallel by default, because waiting is worse than not seeing each other's reply. Who prefers that they see the earlier replies picks sequential; a cap of one call does the same. How the replies are generated (parallel, sequential, one consolidated call) is one setting. Who replies is decided by each member's own triggers and by nothing else, so that two systems never compete; the only party-level choice is an optional backup for a turn that triggers nobody ([party](../server/docs/party.md)).
- A universe carries whole characters, not links to library characters, so a shared card is complete and later library edits do not change it. They join a chat only through the party, because a second way into the prompt would escape the party controls ([libraries](../server/docs/libraries-sharing.md#characters-and-lorebook-of-a-universe)).
- A new chat asks which characters of the universe join (off by default) and whether its lorebook is used (on by default). The card may set other defaults; the choice belongs to the chat. A new profile asks what its library starts with: the default set, nothing, or single cards. Cards nobody asked for look random, and what a later version ships waits in the list for the same reason. Settings and promptbook entries the app needs are not part of the question ([defaults](../server/docs/defaults-seed.md#seeding)).
- Characters have the same rules, instructions and stored values as a universe, not a second system. A rule belongs to its character: its own words, the universe's direct answer, or everyone's messages, last of all. Who goes first is ownership in a narrative chat and turns in a free-form one; the chat type decides, without a setting (2026-12-27, [character-parts](../server/docs/character-parts.md)).
- A party member is part of the story while attached, so muting one changes who replies by itself and not the prompt. Only removing a member takes them out ([party](../server/docs/party.md)).
- The user can make members reply at once, past every party switch, for finer control than triggers give. Such a reply is added to the turn and replaces nothing, and only the members asked for speak: no universe reaction follows ([party](../server/docs/party.md)).
- A story that went the wrong way can be taken back in the same chat, up to a chosen message. Branching is for keeping both ways, and a new chat for every wrong turn is clutter ([chat](../server/docs/chat.md#turn-rules)).
- Regenerating a turn keeps the replies the user asked for by name: the user chose them, and members picked by their switches might not speak again. Such a reply changes only when the user writes a new version of it or deletes it. A new version of one member's reply never touches the other replies ([party](../server/docs/party.md)).
- When the whole party stays silent, the universe does not react ([party](../server/docs/party.md)).

**Text and display**
- Expressions, view rules and choices never change the stored text ([expressions](../server/docs/expressions.md), [choices](../server/docs/choices.md)).
- Choices and tracked state use the ordinary loop of tag or rule -> command -> stored data -> prompt and display. There is no separate game mode.
- Stored values belong to the message they changed with, the user's own edits too, and each such message keeps the full set. A swipe goes back to the message before. Reordering or deleting older messages is not followed up: the user does not need it ([extensions](../server/docs/extensions.md)).
- A card lists its displays; what none names stays out of the State panel ([extensions](../server/docs/extensions.md)).
- Pictures in stored values are for the user's eyes. By default the model is told nothing about pictures or tags; a card asks for a fixed format in its own instruction, and a regex rule finds the picture with the existing commands ([extensions](../server/docs/extensions.md)). A card may list its tags or ids for a stronger model with an expression in that instruction, never with a new command ([command-expressions](../server/docs/command-expressions.md#finding-a-picture)).
- A card is shared with its pictures in one file, so nobody has to make or attach them again (2026-12-27). It is a plain .zip with the readable card file, so a person can make one by hand ([card-pictures](../server/docs/card-pictures.md)).
- Every gallery picture has a short id the user can read, type and change, and tags. A search needs all its tags; what is stored is the id of the picture found, so a random pick stays the same and goes back with the reply ([command-expressions](../server/docs/command-expressions.md#finding-a-picture)). Beside a reply there is one mechanism, `/expression`; it takes a feeling, an id or tags ([expressions](../server/docs/expressions.md)).
- A picture behind the messages belongs to its reply, and the user's own settings win over any card: off unless allowed, with a highest opacity. A place is compared loosely and reused in doubt, because it is flavor ([backgrounds](../server/docs/backgrounds.md)).
- A display may bring its own layout: plain HTML tags and the existing `{{= }}` expressions, no second template language, no scripts, and model text only as text ([card-layout](../server/docs/card-layout.md)).
- A star on lore is only a link. Starring changes no setting of the entry, and the prompt build does not read it ([chat](../server/docs/chat.md)).
- Versions of a reply can be switched only on the last turn, because later turns were written after the chosen text ([chat](../server/docs/chat.md)).
- An avatar is the first gallery picture, not a field of its own, and shows at a size where a face can be recognised (40px): in a chat with several speakers a face is found faster than a name ([images-media](../server/docs/images-media.md)).

**Settings**
- Settings in the profile are the start of a new chat, and the chat holds its own from there on, because a change made for new chats should not alter a running story. What nobody would set for one chat (prompt texts, regex rules, the queue, looks) is read from the profile directly, so a corrected text reaches every chat. The test for each setting: would someone want to change it for one chat? A connection holds its context split the same way ([creation defaults](../server/docs/configuration.md#creation-defaults)).
- Automatic pictures are bounded by a rate and a rest in turns, not by a total: that keeps a long chat affordable without ever running out (2026-12-27). A picture without room waits and a newer request replaces it, since a picture shows where the story is; there is no setting for skipping instead. What the user asks for by hand is never held back.
- Size, steps and CFG set on an image connection go before those of the chat: they belong to the model, and a fast model given the steps of a slow one makes a bad picture ([images-media](../server/docs/images-media.md)).
- ComfyUI takes a workflow of the user's own and finds itself where the prompt goes; the app has no workflow editor, since ComfyUI is one ([providers](../server/docs/picture-programs.md)).
- Pictures in a turn have two settings, place and size, and no separate mode for small previews: Small is that (2026-12-27). Under the text is the default because it never narrows a story; beside it, a picture needs a column wide enough for both. Text and picture are two sections with their own controls, and the user can set a greatest width and height. One row of arrows and dots goes through all of a turn's pictures and their versions; a second row to pick from was too much. Under the text the row shows as many as fit the width, each with its own buttons. The arrow after the last makes another version when one shows, as with text: the user prefers the convenience, since text costs money too.
- Avatars go along with a picture request only once the user switches it on for the connection, since that uploads pictures of characters to the provider and can cost extra (2026-12-27). The dialog shows whose go along ([images-media](../server/docs/images-media.md)).
- Picture style stays with the profile although a chat can set its own: the card's style comes before the profile's, and a copy in the chat would come before the card's.

**Chat window**
- What the side panels offer has no second button in the top bar: a chat starts with useful tabs open, and the user's changes are kept. The start is a shipped default, then the user's own, then what the chat last had ([functional-spec](../ui/nuxtui/docs/functional-spec.md)).
- Pages of the app open in one centered dialog over a chat, not beside it, because beside it they compete with the right panel. Chat settings is one of these pages. Search in a chat is a side panel like the others, so it can have a window of its own ([functional-spec](../ui/nuxtui/docs/functional-spec.md)).

**Connection and setup**
- Everything works over plain HTTP on a home network, so nothing depends on a Service Worker or Web Locks. Dictation is the exception: browsers give the microphone only to HTTPS or localhost.
- HTTPS for other devices is built in and optional: no separate proxy, no certificate to install, and no port opened to the internet. The DNS provider list stays small, so each one can be explained and checked ([home-access](../server/docs/home-access.md)).
- Windows of the UI read and write only the local database; one SharedWorker talks to the server, over REST and SSE ([blueprint](../ui/nuxtui/docs/blueprint.md)).
- An ended session is the only signal to reload the UI. A server update ends every session, so no version checks are needed. A lost connection never blocks an open page.
- An API starts with its provider, and only what that provider needs shows. The provider is a preset, not saved: the row keeps protocol and address. Plain OpenAI compatibility is enough for services that add to it ([provider presets](../server/docs/provider-presets.md)).
- A subscription is used only the way its provider offers it to other apps. ChatGPT plans have such a sign-in ([ChatGPT plan](../server/docs/chatgpt-plan.md)); borrowing another program's client id can cost the user the account (2026-12-27).
- A model on the user's computer is called by the server directly, without a bridge in the browser ([providers](../server/docs/providers.md)).
- Setup on Windows never starts from a PowerShell script (blocked by default) or needs Python. The companion is optional, runs on Node.js, and stays quiet when absent. Node.js is not bundled; the installer points to the official download.

**Lore matching**
- One general lorebook system for every kind of book: keywords first (exact and predictable), then optional methods that find what keywords miss. Each method only says which entries trigger and in what order; selection and budgets are the same for all, so a new method needs no second system.
- The optional methods are chosen per entry, off by default, because not every entry is always relevant and some entries hold a lot of text. What they find only takes the room the other entries left.
- The first is BM25, which needs no model. The second is vectors, joined to BM25 by Reciprocal Rank Fusion; its model is the companion's small one or an embedding connection ([lore](../server/docs/prompting-lore.md#matching-by-meaning)). Any matching that needs a model also has an admin setting for whether the server allows it at all; without it, or when the model fails, matching goes on with keywords and BM25.
- Keywords match whole words with their plurals, close spellings one or two letters off, and messages of the AI as well as the user's (2026-12-26). Before, "ring" was found in "during" and a name only the AI wrote did not count.
- A document is not attached to a chat and searched there. It is one more source of a guided lorebook and becomes entries the user reviews ([guided](../server/docs/guided.md#documents-lorebook)), so it uses the same matching as any lore (2026-12-26). Pages without text go to the model as PDF where the connection takes files, since it can read what the app cannot; text stays the default, as it is cheaper and every model takes it (2026-12-26).
- Pictures from the internet in messages ask first by default, set on the profile and held by each chat ([security](../server/docs/security.md#pictures-in-message-text)).
- Errors stay until they are closed and share one notice, so that a row of them does not pile up ([spec](../ui/nuxtui/docs/functional-spec.md)).
- A problem report is made by hand and shown first; the app has no telemetry and never sends anything by itself. Keys, addresses and names always stay out, chat texts unless the user includes them ([problem-report](../server/docs/problem-report.md)). Requests and error texts of model calls are kept for a limited time, since old ones become useless; counts and costs stay ([usage](../server/docs/usage.md)).
- An API on the user's own computer starts with one request at once; hosted ones start without a limit ([reason](../server/docs/picture-programs.md)).

## Documentation

- A change in behavior updates its design page in the same commit. A decision about the product goes on the page that owns it, or above, with its reason.
- Design pages are present-tense contracts of purpose and ownership, not contracts of identifiers. Invariants are explicit; implementation detail stays local to the code. Page skeleton, size, and formatting rules: [AGENTS.md](AGENTS.md).

## Verification

- Ladder and test-value rules: [verification.md](verification.md).
