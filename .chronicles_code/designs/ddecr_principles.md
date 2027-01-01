---
id: ddecr_principles
kind: design
---
# Product principles, decisions and terms

## Design principles <!-- id: ddecr_principles.1 -->

### Purpose first <!-- id: ddecr_principles.2 -->

- Every page answers: what is this for, core concepts, who owns what, what must always hold, how it fails, what future work must fit.
- Keep a structure only when it serves the purpose and ownership model; otherwise design the owner the system actually needs.
- Straightforward CRUD is implemented once from a standard pattern. Design effort goes to real invariants and flows (prompting, chat/turn flow, jobs/streaming, sync, config, auth, storage).

### Ownership and manager boundaries <!-- id: ddecr_principles.3 -->

- One aggregate, one owning manager; every write goes through it. Repositories are internal to the manager that owns the data; no module reaches around an owner.
- Boundary owners: `storage` is the only package importing `database/sql`; `httpapi` the only HTTP body decoder; `api` the only provider protocol speaker; `scroll` the only owner of prompt order/budgets; the auth/space managers the only owners of profile isolation.
- Lift shared mechanics into an extensible base (registry + handler contract + lifecycle + error mapping) so new families stay thin and declarative.
- One mechanism per concern: notification/invalidation, validation, patch merge, and HTTP error mapping each have exactly one implementation; per-transport codecs are distinct owners rather than duplicates (storage classifies DB errors, `api` parses upstream SSE, `httpapi` frames downstream SSE and maps errors to HTTP, durable-payload decoders live with their owning manager).
- Prerequisites are fixed at the owning layer. Never stub, emulate, or mount a second copy downstream.

### Change discipline <!-- id: ddecr_principles.4 -->

- Pre-1.0: no compatibility shapes or conversions for older files, formats or APIs; version bumps make stale ones fail loud. Until 1.0, existing databases are still upgraded by schema migrations, so the user's data survives; at 1.0 those are folded into one base schema, after the user's own database is up to date, so 1.0 starts clean (storage (ddecr_storage.1)).
- Releases are alpha or beta (`1.0.0-beta.N`) until the user has tested the app and confirms 1.0. One file, the root `VERSION`, holds the number, and a build between releases names its commit, so a report says exactly what ran (tooling (ddecr_architecture.10)).
- Root-cause fixes only: no symptom band-aids, no silent error swallowing, no partial migrations.
- When reality contradicts a design page, fix the page in the same change. When a flaw invalidates an upstream design, stop and reconcile before building on it.

### LLM chat is the product <!-- id: ddecr_principles.5 -->

- The product is an LLM roleplay/scenario chat program: features serve long-form card-driven chat (streaming, swipes/regenerate, branch/continue, party, lore/prompt/regex/commands, prefix reuse, multi-window workspace), not a generic CRUD or tool platform.
- Chat is a turn state machine owned by one manager; streams, jobs, and UI views are projections of that state. Prompt order is structural (fixed contributors + scoped blocks), and model/behavior settings live with the connection/profile, not a loose anchor table.
- Prompt assembly is a deterministic pipeline with explicit contributors, budgets, and future seams.
- The server is UI-agnostic: REST + modern HTTP streaming + a generic namespaced UI datastore + a generic static UI host.
- The UI never worries about sync or storage: one specialized layer (SharedWorker + Dexie + Pinia) owns transport, outbox, validation, and reactive read models; components only read models and enqueue intents.
- Reference point is SillyTavern-class roleplay chat (cards, greetings, swipes/regenerate/branch/continue, lorebook/author notes, prompt presets, connection profiles); we keep its product purpose and improve ownership, prefix reuse, and multi-window UX instead of copying its implementation.
- Prefix-first: prompt prefix reuse/cache keys are a first-class invariant of scroll; anything that changes prefix identity (connection switch, prompt/lore/scope edit, party scope) must be explicit, scope-correct, and safe mid-chat.
- Generalized insertion foundation: lorebook entries, the description and lorebook of a character, and starred entries share one insertion spec (text, keywords/triggers, priority/order, surfaces/scope, transient/budget, ignore-budget, recursion) with per-variant defaults and hidden advanced overrides; instruction sets are structural instructions, not entries. Cadence 1 is the only "always": an entry with no trigger on stays out, so the triggers alone say when it joins. `ignore_budget` is the force-into-context flag: high-importance entries are hard inserts exempt from the lore pool, append cap, and lore trimming, always count in `LB`/MCW, and are never silently dropped (MCW overage follows the rebuild/hard-error regimes); starred entries use the same foundation (no arbitrary fixed cap).
- Party model: user and LLM party members are directly supported from character sheets; in a narrative chat LLM members are second-class in turn management (they speak as stages/reactions beside the primary and never open or advance a turn), in a free-form party (ddecr_party.9) all are equals; the party roster is chat-owned.
- Fire-and-forget commands: the regex/command system is the flexible deterministic non-blocking automation mechanism (slash commands, quick replies, response regex/action tags, generated commands); provider tool calling is at most a later optional adapter.
- Standard chat ergonomics belong to the product: streaming stays bottom-anchored while at the bottom and releases the lock when the user scrolls up; every surface exposes a clear close/back; light/dark covers the whole canvas; complexity is hidden by default but every setting stays reachable.
- Local-first by default: passwordless single-user setup is the default for local use; multi-user accounts/roles/admin exist for shared hosting, and modes switch both ways under one invariant (at least one active admin always exists).

### Product decisions <!-- id: ddecr_principles.6 -->

Rule, then reason. The linked page owns how it works.

**Prompt**
- Roleplay experience ranks above cache hits. The end of the prompt is rebuilt every turn on purpose, so instructions stay next to the newest message, where models weigh them most ([measurements](../../docs/plans/prompt-cache-tail.md)).
- A party member's call starts with the story's prefix exactly as it was sent and adds what it needs behind it as a block of its own; a member on another provider, account or model gets a normal build (layout (ddecr_prompting.16, "the-storys-prefix-in-other-calls")). One scope says who an instruction is for (everyone, the narrator, party members) and in which chat style, for universes, characters and the promptbook alike. Everyone and any style is the default, because general text can be shared by all calls; only what is really for one role is set apart ([words](../../server/docs/card-format.md#narrator-and-party)).
- The newest user message is always the last and most recent part of the prompt, after the post instructions. User messages tend to be short, so the instructions still sit close to the end.
- Instructions are a hard requirement and are never cut. Lore is soft: people expect it to be there, but it matters less than the chat. Its cap is a percent of the whole context, because a cap that moves with the instructions would surprise people. The default is low (15%), and lower still for lore added between rebuilds (15% of that), so triggered lore does not use up the turns that could be appended (lore-budgets (ddecr_prompting.47)).
- Lore marked "ignore budget" always goes in when it triggers, on top of the lore cap and the mid-chat cap, even if that takes a rebuild. It is meant only for entries the story cannot do without, because its room comes out of the chat history. Priority decides which other lore gets the space that is left; no part of the cap is held back for lore that triggers later.
- The prompt never holds two versions of the same information, because the model may follow the old one. One exception: edited lore that was already sent appends an updated copy with the next message, and older copies stay until the next rebuild, since rebuilding or changing sent text on every edit would cost the cache constantly. The newest copy says that it replaces the earlier ones. Lore switched off or deleted after it was sent forces a rebuild, because the user expects it gone (lore-budgets (ddecr_prompting.47)).
- A character's personality and looks belong to its description, so they join the story together and nobody writes them twice. When the AI writes that character, both are repeated near the end of the prompt on purpose, to reinforce them; it is the same current text, not a second version (lore (ddecr_prompting.39, "variant-defaults")).
- Only chat history is compressed by itself, ahead of time. Instructions, cards and lore are text an author checks, so a lossy rewrite needs their review (companion (ddecr_companion.1)). An LLM is an alternative method, off by default, and shortens one turn at a time: summaries of long ranges lose facts and cost money.
- The COT the AI writes before a reply is cheap and says what a turn did, so it stands for old turns, for party members as well. It is asked for only where it is used, and used only where it is clearly shorter than the message; a COT longer than a short reply would cost more and say less (prompting-scroll (ddecr_prompting.26)).
- The persona and party names are kept words when a turn is compressed, as a safeguard with no setting of its own.
- Example messages may leave the prompt: once there are replies, they carry the style, so the room goes to the story. The user chose Once as the default because it is good enough most of the time; Always and Periodic are for stories that drift (prompting-examples (ddecr_prompting.36)).
- Recalled old turns are optional and marked as past with their turn number, so the model does not take them for the present (prompting-scroll (ddecr_prompting.29)).

**Limits and waiting**
- Pictures, music and other extras never make the story wait. They are not the focus, so the model writes a command and goes on, and the result shows up when it is ready. This is a reason for commands instead of tool calls, where the model waits for each result (actions (ddecr_chat.37)).
- Judge a choice by what the user sees: waiting, limits, errors. The provider sets the hard ceilings.
- The app invents no limits. Calls run in parallel up to the caps the user set; without a cap, the queue backs off when the provider refuses and slowly climbs again (generation (ddecr_chat.27)). An unset response size sends no limit, so a reply is never cut by a number nobody chose.
- Shared space has one limit per profile, for its media files together and off by default, because an administrator cares about the space in all and not about what fills it. At the limit only new files are refused: the story goes on and nothing is deleted by itself (media limit (ddecr_media.10)).
- Staying for some turns and not repeating for some turns belong to lore that comes and goes (transient, or with a chance), because ordinary lore stays in the prompt once sent (lore (ddecr_prompting.41)).
- Party members react to the story, not to each other, and once per story turn, because the chat is a narrative and not a chatroom (party (ddecr_party.1)).
- A chat of equals is its own type, so the narrative stays as it is. Its turn order is one weight per member (waiting, being named, some chance), because waiting alone lowers whoever just spoke and no further rule is needed. Its brake is one mechanism, a break as long as the reply takes to read, so the user can keep up; Pause lets a reply finish unless the user sets it to cut (party-chat (ddecr_party.9)).
- Without a password every device in the home network gets in, with a warning where the network is opened, instead of a password being forced: "this is a entertainment product at the end of the day, just add a warning message ... and let the user use the product how they want it". The internet still needs a password (security (ddecr_access.9)).
- A library entry remembers where it came from and can go back to it. The source is kept beside the entry and never in the card, because a shared card should not say where somebody's copy was found. Going back is always asked for and confirmed, since it drops the user's own changes, and a link is only looked at when the user asks: a card must not change by itself, and the site should not learn when the app is used (sources (ddecr_library.6)). A profile file is made of parts because moving to another computer, keeping a copy, and taking over only the settings are one job with a different choice each time; the user asked for keeping settings without the chats. Its entries are the same files a single export makes, so there is one format to maintain and a card can be taken out by hand (profile file (ddecr_library.5)).
- One card serves both types: tags recommend and may preselect the style of a new chat, their order says which one a card for both leans to (few cards are clearly one or the other), nothing blocks, since there is no reason a card cannot be used either way (chat-styles (ddecr_party.15)).
- A new connection starts at 64k of context, not at the model's maximum: that covers most roleplay, and models lose track of the middle of a very long context. It is a starting value in plain sight, not a limit (providers (ddecr_providers.1)).
- Holding a chat on one upstream provider of a router starts as the router does by itself: on for OpenRouter, off for NanoGPT, where holding it may leave the subscription. A provider the user picks fails loud when it is down unless they choose another, because a silent switch loses the prompt cache (providers (ddecr_providers.1)).
- Party members answer in parallel by default, because waiting is worse than not seeing each other's reply. Who prefers that they see the earlier replies picks sequential; a cap of one call does the same. How the replies are generated (parallel, sequential, one consolidated call) is one setting. Who replies is decided by each member's own triggers and by nothing else, so that two systems never compete; the only party-level choice is an optional backup for a turn that triggers nobody (party (ddecr_party.1)).
- A universe carries whole characters, not links to library characters, so a shared card is complete and later library edits do not change it. They join a chat only through the party, because a second way into the prompt would escape the party controls (libraries (ddecr_library.3)).
- A new chat asks which characters of the universe join (off by default) and whether its lorebook is used (on by default). The card may set other defaults; the choice belongs to the chat. Single lorebook entries and optional instructions can be switched there too, and later in the chat, for that chat only, so a story can leave a part out without a second copy of the card. A new profile is guided through who the user plays, a first connection, and what its library starts with: the default set, nothing, or single cards. Each step can be skipped. Cards nobody asked for look random, and what a later version ships waits in the list for the same reason. Settings and promptbook entries the app needs are not part of the question (defaults (ddecr_storage.21)).
- A chat has one lorebook of its own, always there, because facts of one story need an obvious place with a temporary scope. Starred lists its starred entries and is no second system: "Starring itself is just a quick access". It is not called Notes, because that word made it look like one; only the button that makes an entry with the defaults of a note says Add note. "Notes are too common, with multiple meanings": what its maker wrote about a definition, "a creation meta note for referencing/summary without having to mentally look at the object directly", is Creator's notes everywhere and is never sent in a chat or a picture. That is why library lists and pickers show a line of it, and why lorebooks and promptbook entries have it too. What a chat takes from its universe or the library can be changed in the chat too, since "user choice should always be king". It is referenced with a patch over it instead of copied, so a chat still gets later corrections of the card; an entry removed on purpose never comes back by itself. The Library and Settings are where the definition is edited, and a chat's panels change only the chat (lore (ddecr_prompting.49)). Each thing has one home: instructions in Prompts, starred entries in the Lore panel, whole lorebooks in the Lorebooks dialog, and the Card panel one line to each.
- The Lore panel is "purely for quick starred notes with chat level on top, and character on bottom", since "too much is involved in a normal lorebook that it realistically can't fit in a side panel". Reading and changing lorebooks happens in a large dialog over the chat, which can be a window of its own and is built like the library's, "but for chat".
- A character sheet has no field for reminders. It was a second notes system beside starred entries, and "having it defined on the character definition doesn't quite make sense". A character has a lorebook like a universe, and a note about a member belongs to the chat (rules (ddecr_prompting.51)).
- Characters have the same rules, instructions and stored values as a universe, not a second system. A rule belongs to its character: its own words, the universe's direct answer, or everyone's messages, last of all. Who goes first is ownership in a narrative chat and turns in a free-form one; the chat type decides, without a setting (character-parts (ddecr_party.22)).
- A party member is part of the story while attached, so muting one changes who replies by itself and not the prompt. Only removing a member takes them out (party (ddecr_party.1)).
- The user can make members reply at once, past every party switch, for finer control than triggers give. Such a reply is added to the turn and replaces nothing, and only the members asked for speak: no universe reaction follows (party (ddecr_party.1)).
- A story that went the wrong way can be taken back in the same chat, up to a chosen message. Branching is for keeping both ways, and a new chat for every wrong turn is clutter (chat (ddecr_chat.5)).
- Regenerating a turn keeps the replies the user asked for by name: the user chose them, and members picked by their switches might not speak again. Such a reply changes only when the user writes a new version of it or deletes it. A new version of one member's reply never touches the other replies (party (ddecr_party.1)).
- When the whole party stays silent, the universe does not react (party (ddecr_party.1)).

**Text and display**
- Expressions, view rules and choices never change the stored text (expressions (ddecr_media.21), choices (ddecr_chat.57)). Choices and tracked state use the ordinary loop of tag or rule -> command -> stored data -> prompt and display. There is no separate game mode. Instructions that should only sometimes apply are lore entries, not promptbook entries: "The instruction can be injected as a transient probability or keyword instruction that is more definitive in instruction". A shipped lorebook of them is an optional import, because the triggers are personal (defaults (ddecr_storage.19)). An instruction and the rule that reads its answer are "two parts really which is not easily associated", so each names the other in the app. The tag they share is the link; no second definition of a pair exists that could go stale (surfaces (ddecr_uishell.7)).
- Stored values belong to the message they changed with, the user's own edits too, and each such message keeps the full set. A swipe goes back to the message before. Reordering or deleting older messages is not followed up: the user does not need it ([extensions](../../server/docs/extensions.md)).
- A card lists its displays; what none names stays out of the State panel ([extensions](../../server/docs/extensions.md)).
- Pictures in stored values are for the user's eyes. By default the model is told nothing about pictures or tags; a card asks for a fixed format in its own instruction, and a regex rule finds the picture with the existing commands ([extensions](../../server/docs/extensions.md)). A card may list its tags or ids for a stronger model with an expression in that instruction, never with a new command (command-expressions (ddecr_chat.51)).
- A card is shared with its pictures in one file, so nobody has to make or attach them again. It is a plain .zip with the readable card file, so a person can make one by hand ([card-pictures](../../server/docs/card-pictures.md)).
- Every gallery picture has a short id the user can read, type and change, and tags. A search needs all its tags; what is stored is the id of the picture found, so a random pick stays the same and goes back with the reply (command-expressions (ddecr_chat.51)). Beside a reply there is one mechanism, `/expression`; it takes a feeling, an id or tags (expressions (ddecr_media.21)).
- A picture behind the messages belongs to its reply, and the user's own settings win over any card: off unless allowed, with a highest opacity. A place is compared loosely and reused in doubt, because it is flavor (backgrounds (ddecr_media.29)).
- Music is off by default and the app ships none: taste is subjective. Tracks are grouped by mood and by the user's own categories; what the user picks by hand holds until the story names the next mood. A track made in a chat belongs to that chat until the user takes it into their own music (music (ddecr_media.38)).
- A display may bring its own layout: plain HTML tags and the existing `{{= }}` expressions, no second template language, no scripts, and model text only as text (card-layout (ddecr_library.19)).
- A star on lore is only a link. Starring changes no setting of the entry, and the prompt build does not read it (chat (ddecr_chat.1)).
- Versions of a reply can be switched only on the last turn, because later turns were written after the chosen text (chat (ddecr_chat.1)).
- An avatar is the first gallery picture, not a field of its own, and shows at a size where a face can be recognised (40px): in a chat with several speakers a face is found faster than a name (images-media (ddecr_media.1)).

**Settings**
- Settings in the profile are the start of a new chat, and the chat holds its own from there on, because a change made for new chats should not alter a running story. What nobody would set for one chat (prompt texts, regex rules, the queue, looks) is read from the profile directly, so a corrected text reaches every chat. The test for each setting: would someone want to change it for one chat? A connection holds its context split the same way (creation defaults (ddecr_storage.10)). A setting stands where the thing it belongs to is: Connections > Defaults holds only which connection does what, and the rest of a new chat's start and the app's own texts are Settings tabs, because one page of leftovers makes no sense to a user. What concerns the server and everyone on it is a page of its own for administrators, Server, after Settings, because Settings is a person's own. Debug and About stay there: everyone needs reports, the version and the license.
- Automatic pictures are bounded by a rate and a rest in turns, not by a total: that keeps a long chat affordable without ever running out. A picture without room waits and a newer request replaces it, since a picture shows where the story is; there is no setting for skipping instead. What the user asks for by hand is never held back.
- Size, steps and CFG set on an image connection go before those of the chat: they belong to the model, and a fast model given the steps of a slow one makes a bad picture (images-media (ddecr_media.1)).
- A picture is not thrown away because its turn is: it leaves the story and stays in the chat's Gallery, where the user deletes it (images-media (ddecr_media.1)).
- A chat is exported with its pictures and its music unless the user switches one off.
- ComfyUI takes a workflow of the user's own and finds itself where the prompt goes; the app has no workflow editor, since ComfyUI is one (providers (ddecr_media.16)).
- Pictures in a turn have two settings, place and size, and no separate mode for small previews: Small is that. Under the text is the default because it never narrows a story; beside it, a picture needs a column wide enough for both. Text and picture are two sections with their own controls, and the user can set a greatest width and height. One row of arrows and dots goes through all of a turn's pictures and their versions; a second row to pick from was too much. Under the text the row shows as many as fit the width, each with its own buttons. The arrow after the last makes another version when one shows, as with text: the user prefers the convenience, since text costs money too.
- Avatars go along with a picture request only once the user switches it on for the connection, since that uploads pictures of characters to the provider and can cost extra. The dialog shows whose go along (images-media (ddecr_media.1)).
- Picture style stays with the profile although a chat can set its own: the card's style comes before the profile's, and a copy in the chat would come before the card's.

**Chat window**
- What the side panels offer has no second button in the top bar: a chat starts with useful tabs open, and the user's changes are kept. The start is a shipped default, then the user's own, then what the chat last had (functional-spec (ddecr_uibehaviour.1)).
- Pages of the app open in one centered dialog over a chat, not beside it, because beside it they compete with the right panel. Chat settings has a dialog of its own, titled with the chat: Library and Settings belong to the profile, and a chat changes only itself. A chat overrides nothing its connection holds, such as the context size: a second connection does that, and switching between them is one click. Search in a chat is a side panel like the others, so it can have a window of its own (functional-spec (ddecr_uibehaviour.1)).

**Connection, setup, interfaces and the guide:** DESIGN-setup.md (ddecr_principles.9).

**Lore matching**
- One general lorebook system for every kind of book: keywords first (exact and predictable), then optional methods that find what keywords miss. Each method only says which entries trigger and in what order; selection and budgets are the same for all, so a new method needs no second system.
- The optional methods are chosen per entry, off by default, because not every entry is always relevant and some entries hold a lot of text. What they find only takes the room the other entries left.
- The first is BM25, which needs no model. The second is vectors, joined to BM25 by Reciprocal Rank Fusion; its model is the companion's small one or an embedding connection (lore (ddecr_prompting.39, "matching-by-meaning")). Any matching that needs a model also has an admin setting for whether the server allows it at all; without it, or when the model fails, matching goes on with keywords and BM25.
- Keywords match whole words with their plurals, close spellings one or two letters off, and messages of the AI as well as the user's, so "ring" is not found in "during" and a name only the AI wrote counts.
- A document is not attached to a chat and searched there. It is one more source of a guided lorebook and becomes entries the user reviews (guided (ddecr_library.13)), so it uses the same matching as any lore. Pages without text go to the model as PDF where the connection takes files, since it can read what the app cannot; text stays the default, as it is cheaper and every model takes it.
- What belongs to one chat saves itself, with Undo: it is temporary and changed on the fly, so a Save button only gets in the way. A definition is used by many chats and keeps the usual Save and Cancel (design-rules (ddecr_uishell.26)).
- Pictures from the internet in messages ask first by default, set on the profile and held by each chat (security (ddecr_access.16)).
- Errors stay until they are closed and share one notice, so that a row of them does not pile up (spec (ddecr_uibehaviour.1)).
- A second model may reword each reply, for example a fast smart one for the story and another for the prose. The original shows while it streams, is then replaced and stays as a swipe, because seeing it matters more than hiding it (rewording (ddecr_chat.40)). Summaries are made turn by turn, through any connection the user picks, with an instruction they can edit, and keep the detail when unsure; summaries of longer ranges lose and mislead too much without a timeline of the story (compression (ddecr_companion.5)). No judge finds bad replies and regenerates them: little value for the wait. Tried models, and later the newest release, come from one file in the public repository that the app reads now and then, so they stay current without an app update; it suggests and never chooses (online file (ddecr_access.39)).

### Documentation <!-- id: ddecr_principles.7 -->

- A change in behavior updates its design page in the same commit. A decision about the product goes on the page that owns it, or above, with its reason.
- Design pages are present-tense contracts of purpose and ownership, not contracts of identifiers. Invariants are explicit; implementation detail stays local to the code. Page skeleton, size, and formatting rules: [AGENTS.md](../../docs/AGENTS.md).

### Verification <!-- id: ddecr_principles.8 -->

- Ladder and test-value rules: [verification.md](../../docs/verification.md).

## Design decisions: connection, setup and interfaces <!-- id: ddecr_principles.9 -->

**Purpose.** Product decisions about networks, devices, providers, installation, interfaces and the guide, each with its reason. The principles and the other decisions are in DESIGN.md (ddecr_principles.1); the linked page owns how it works.

### Decisions <!-- id: ddecr_principles.10 -->

- Everything works over plain HTTP on a home network, so nothing depends on a Service Worker or Web Locks. Dictation is the exception: browsers give the microphone only to HTTPS or localhost.
- The first setup asks the few server questions that are hard to find later: who uses it, who can open the app, whether the companion is used, and the two settings that depend on these. Compression is recommended for everyone; lore by meaning costs processor time and starts off for several people. All are filled in, so creating the account is enough. Who uses it is not stored, because it only suggests the rest. Sign-in times, upload sizes, proxies and public links stay out: their defaults are safe and rarely change.
- Opening the app to other devices needs a password on the account, since nobody there could sign in without one. The change applies at once: a restart in the middle of a setup looks like a crash.
- HTTPS for other devices is built in and optional: no separate proxy, no certificate to install, and no port opened to the internet. The DNS provider list stays small, so each one can be explained and checked (home-access (ddecr_access.21)).
- Windows of the UI read and write only the local database; one SharedWorker talks to the server, over REST and SSE (blueprint (ddecr_uiinternals.1)).
- An ended session is the only signal to reload the UI. A server update ends every session, so no version checks are needed. A lost connection never blocks an open page.
- An API starts with its provider, and only what that provider needs shows. The provider is a preset, not saved: the row keeps protocol and address. Plain OpenAI compatibility is enough for services that add to it (provider presets (ddecr_providers.14)).
- A subscription is used only the way its provider offers it to other apps. ChatGPT plans have such a sign-in (ChatGPT plan (ddecr_providers.17)); borrowing another program's client id can cost the user the account.
- A model on the user's computer is called by the server directly, without a bridge in the browser (providers (ddecr_providers.1)).
- Setup on Windows never starts from a PowerShell script (blocked by default) or needs Python. The companion is optional, runs on Node.js, and can be switched off, so nothing starts it, looks for it or mentions it; the first setup asks, because a line in the console is easily missed. Node.js is not bundled; the installer points to the official download. It is installed once per user, outside the app folder, because the user replaces the app folder with every build; a feature that lacks it says that it is not installed, never "try again later".
- A problem report is made by hand and shown first; the app has no telemetry and never sends anything by itself. Keys, addresses and names always stay out, chat texts unless the user includes them (problem-report (ddecr_access.34)). Requests and error texts of model calls are kept for a limited time, since old ones become useless; counts and costs stay (usage (ddecr_providers.24)).
- An API on the user's own computer starts with one request at once; hosted ones start without a limit (reason (ddecr_media.16)).
- An account chooses its interface; an administrator decides which there are and what a new account starts with. Most servers have one user, who sees one choice in one place and no administration. Every interface keeps an address of its own, so a broken one never locks anyone out (static-host (ddecr_access.28)).
- The app explains itself with a built-in guide of short answers, closed depth and links to the exact place, because nobody looks at a readme and a wiki makes the eyes glaze over. It is reached from the profile menu on every page, in a chat or not, and loads only when opened (guide (ddecr_uibehaviour.23)).

## Glossary <!-- id: ddecr_principles.11 -->

The words of the code and the design pages. The words players see are explained in the [in-app guide](../../ui/nuxtui/src/guide/en/glossary.md).

| Term | Meaning |
|---|---|
| Universe | Scope-agnostic instruction anchor (micro to macro: single NPC/event up to world simulation): instruction sets, post-instructions, scenarios (with greetings), optional lorebook/regex/tags, bundled characters, gallery. Core composable primitive. |
| Scenario | Selectable overlay on a universe; carries its own instructions, post text, greetings, and image style (layered image-style bias); applies to the chat it is selected in (no scenario scope); switching appends the opener as a boundary or replaces the tail, never stacks. |
| Greeting | Prefilled boundary message of a scenario; initial choice picked at chat creation (`greeting_index`); variants live in chat settings (`greetings` + `greeting_index`); only the current scenario's newest greeting is variant-selectable; never a regenerate target. |
| Avatar | The first picture of a character's or universe's gallery; shown beside its name. Initials without one. |
| Character | Reusable cast entity: specialized sheet (description, a lorebook of its own, appearance and personality that join with the description, example dialogue, gallery); also usable as a user persona. |
| Insertion foundation | One entry spec shared by lorebook entries, the description of a character, and starred entries: text, keywords/triggers, priority/order, surfaces/scope, transient/budget, recursion; per-variant defaults + hidden advanced overrides; instruction sets are structural instructions, not entries. |
| Persona | Character marked as the user's self in a chat; controls `{{user}}` identity and the chat define. |
| Free-form party | Chat type `party`: user and members as equals, no narrator; the server weighs who is next, the windows pace it. The other type is Narrative (`story`). |
| Bundled character | Full character sheet stored in a universe card with a `key`; joins a chat only through the party, as a copy in the library. |
| Party | Roster of user and LLM characters in a chat; in a narrative chat LLM members generate stages beside the primary, trigger universe reactions, and never open or advance a turn; chat may append party/universe instruction text. |
| Lorebook / lore entry | Book of triggerable entries; homes `G1` chat (exactly one book per chat), `G2` universe, `G4` user, `G5` character (`G3` reserved); natively supported in all scopes. A chat references the lorebooks of its universe and library and lays its own changes over them. |
| Starred entry | A lorebook entry with a star, listed under Starred for quick access (no fixed cap, no second content store). The star changes nothing about the entry. Add note makes a transient, ignore-budget entry with cadence 1 in the chat's lorebook, which never affects the prefix cache; it can be about a party member (`character_id`). |
| Creator's notes | The `note` of a definition (universe, scenario, instruction, character, lorebook, promptbook entry, regex rule): for people, to know what it is without opening it. One line of it shows in library lists and pickers. Never in a chat or picture prompt; guided add may read and write it, since it helps the user make definitions. Not lore. |
| Card extension / extension store | Card-declared tracked-data definition; per-chat records keyed `(ext_uid, namespace, entry)` (same single-table compound-key pattern as UI state), validated/revisioned, low-criticality sandbox written by commands/regex extraction, injected as current-state volatile tail data, shown in the State panel from a declarative `display`. |
| Choices | Answers offered under the newest reply as buttons; stored per reply text in `meta.choices`, written by `<choices>` or `/choices`. |
| Update token (revision/updated_at) | First-class durable column on every table/entity; writes supply expected state for compare-and-swap (409 on mismatch). |
| Promptbook | Profile-owned named prompt supplements referenced from profile/chat settings, never from cards; profile default promptbook and default lorebook attachments preselect new chats. |
| Quick reply | Profile snippet with a `/` shortcut, optionally categorized, ordered, and limited to one chat style. |
| API row / connection | API row: endpoint, protocol, auth, concurrency. Connection: model, options, routing, tokenizer, context size, limits. |
| Connection role | Capability-level profile default connection slot: normal chat (`chat.connection_id`), party text (response + generation pair), universe reaction (optional; uses the generation role), rewording (`reword.connection_id`), image (`image.connection_id`), image text (`image.text_connection_id`), guided (`guided.connection_id`). |
| Creation default | A profile setting that a new chat or connection copies and then holds; later changes in Settings reach only what is made after them (configuration (ddecr_storage.10)). |
| Chat connection | `connection_id` of the chat, copied from the default when it is made; none blocks with an inline warning, never a silent substitute; quick switch locks during an active text job. |
| Cache identity | Base URL + secret account + model + cache-affecting variant; never connection row id, sampling/limits, or connection scroll. Same identity shares a cache; different identity is a separate cache. |
| Secret | Write-only encrypted credential referenced by name/account from API rows. |
| Profile / space | Per-account data directory and manager stack (`users/<id>/`); one space per account. |
| Auth modes | Single (default): passwordless first setup creates an admin; this computer and the home network auto-enter. Multi-user: accounts/roles/admin plus invitations. Modes switch both ways with remediation; at least one active admin always exists. |
| Profile defaults | Seed-backed profile config plus default lorebook and promptbook attachment lists; profile reset preserves API credentials/secrets and restores shipped defaults. |
| Chat | One conversation bound to a universe/scenario/greeting, settings, party, lorebook, chat log, images, favorites, search. |
| Row | A settled message in the chat log; identity = id, order = `(position, id)`. |
| Boundary | A `user` row or greeting row that opens a turn. |
| Turn | A boundary plus all rows ordered after it until the next boundary; ordinal derived from boundary count. |
| Current turn / tail | Rows after the last boundary plus the reserved positions of running stages; never holds a user row. |
| Stage | Generation phase in a turn: `main`, `party:<memberId>`, `party:group`, `universe:<n>`. |
| Variant | One alternative text of a reply, stored on its row; only the selected one is the row text that prompts and search read. |
| Main slot | The single payload slot carrying new user text (`MainText`), turn refs (`MainTurnRefs`), or continuation (`MainContinue`). |
| Job | Server-owned async operation (reply, regenerate, continue, image, entity image, guided, speech) with a state and one event log. |
| Stream | SSE response attached to a job; carries ordered events with `id:` sequence numbers and exactly one terminal event. |
| Snapshot / resync | `GET /chats/{id}/state` read plus the stream `snapshot` event replacing client job/chat state on gaps or reconnect. |
| Idempotency key | Client-stable key on job-creating POSTs; replay attaches or replays instead of creating a duplicate job. |
| Guided artifact | Structured content result from a guided template/schema call (universe, scenarios, greetings, character sheet, lorebook, lore entry). |
| Guided workflow | Transient dialog stepper/chaining universe -> scenarios -> greetings (+character); host-draft context structured summary sent identically to preview and generation; stale-host guard; accepted results merge into host draft (greeting targets selected scenario append/replace; universe replaces shell; scenarios appended), never writes server; host Save only. |
| Scroll | Read-only context assembly that fits prompt blocks into the context window under budgets and cache rules. |
| MCW | Max context window used by scroll budgets (the context size of the connection; no silent fallback). |
| Budget buckets | Hard order `INSTRUCT -> CT -> MRT -> LB`; available `AT` split into R (append headroom), V (verbatim), C (compressed), S (summary). |
| Surface | Audience slice of scoped prompt blocks: `user`, `party`, `universe`; lore `surfaces` filter entries per surface. |
| Scroll profile / scope ID | Named payload shape (`scene`, `party-piggyback`, `party-short`, `universe-party`, `universe-short`, `image-textgen`) and its stable caller id (`main`, `party:<memberId>`, `party:group`, `universe:...`, `image`). |
| Cache entry | Engine state per `(chat, cache identity, surface, grouping, profile, scope id)`; owns blocks, prefix hash, prompt cache key, response-id chain, TTLs. |
| Prefix hash | Hash over static blocks + scroll blocks (summary/middle/verbatim) + request-rule revision; never includes lore appends, transient lore, action writer, volatile turns, post instructions, or main. |
| Prompt cache key / MainKey | Prompt cache key = `cd-`(chat, cache identity), stable while the prefix grows; MainKey hashes the main message and gates response-id reuse only. |
| Sticky presence / OFFSTAGE | Sticky-mode party member stays present until an `OFFSTAGE` output or removal; normal mode triggers per turn. |
| Action queue / message key | Per-owner FIFO queue for queued LLM operations (`send`, `regenerate`, `continue`, `party`, `cancel`, `image`, `image.regenerate`, entity `image.generate`, guided); unique message key (`Idempotency-Key`) dedupes, group/owner lock serializes; one active generation action, cancel applied immediately; mirrored by the UI outbox; distinct from commands/action tags. |
| Command | Deterministic fire-and-forget `/name args` control (composer, quick reply, response rule, or action tag) parsed/executed once; no tool protocol. |
| Action tag | Registered in-band tag hidden during streaming, stripped from stored text, and dispatched after streaming; unknown tags stay visible. |
| Surface host / window | Where a UI surface runs: rail/panel, overlay, page, or a real browser window (`/popout/<surface>`); OS windows provide multi-monitor use and are peers, pin context, transfer hosts with state intact, and closing a window/popout restores the prior host. |
| Lore trigger methods | Turn, keyword (match window, fuzzy, word order), relevance, probability; OR order; recursion passes (separate); transient; ignore-budget; surfaces. |
| Bundle | Portable archive of library entities (JSON bundle, or a zip archive with its pictures). |
| Shared folder | Public or profile drop folder for exchange files; no automatic import/export. |
| Seed / provenance | Shipped defaults applied to profile config as missing leaves with per-leaf status/hash; reimport resets selected leaves. |
| UI state | Generic server-side JSON rows in one table addressed `(ui, namespace, key, scope)` with revisions and a change feed. |
| UI project / theme folder | Independent app under `ui/<theme>/` (own deps/docs/build); its built static folder lives under the server's themes root and is served at `/<theme>/`. |
| Shipped / start / landing UI | The one the server comes with (`nuxtui`), the one that shows the login page and is given to new accounts, and the one an account gets when it opens the bare address (static-host (ddecr_access.28)). |
| Saved look | Theme, color set, appearance and custom CSS under one name, kept with the display settings and exchanged as a file. |
| Companion | Optional Node.js LLMLingua-2 sidecar over loopback for prompt compression. |
| Job lost | Typed stream error when a live job cannot be resumed (e.g. server restart); the client resyncs from the state snapshot. |
| Capabilities | `GET /capabilities` handshake: API version, feature flags, build version. |
