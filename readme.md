# Chronicles Decree

Chronicles Decree is a chat app for long stories and roleplay with language models. It runs on your own computer, opens in the browser, and keeps your chats and cards in a local folder. You bring the model: a key for a provider, or a model program on your own machine.

> **In development, before 1.0.** It is usable today, but it changes often and data formats can change between versions. A version that cannot read older data says so and leaves the data as it is.

## Why Chronicles Decree?

- **One card for any size of story.** A universe card holds a single character, a scene or a whole world: instructions, scenarios with their own greetings, whole characters, lore, rules, pictures and tracked values. SillyTavern cards can be imported.
- **Long chats stay affordable.** Many providers charge less for a prompt start they have seen before (prompt caching). The app keeps the start of the prompt the same from turn to turn and rebuilds only the end, so lore, tracked values and instructions stay fresh without giving up that discount.
- **Long chats keep their memory.** Recent turns are sent in full, older ones compressed or as summaries, shared out over the context size you set.
- **A cast, not one voice.** Party characters can answer beside a narrator, or you chat with them as equals without one. Each can use its own model.
- **One app instead of many add-ons.** Lorebooks, regex rules, commands, pictures, speech, guided writing, search and backups come with it and work on the same data.
- **Your screen, your layout.** Chats, panels and editors open side by side or in windows of their own, also on another monitor, and stay in sync.
- **Yours.** Everything is stored locally, and the app has no telemetry. It works for one person without a password, or for several with accounts.

New here? The app has a guide: profile menu > **Help / Guide**, also [readable here](ui/nuxtui/src/guide/en/README.md).

Jump to: [Features](#features) | [Install](#install) | [Privacy](#privacy-and-remote-access) | [How it works](#how-it-works) | [For developers](#for-developers) | [License](#license)

---

## Features

### Models and connections

- **Providers:** OpenRouter, NanoGPT, Anthropic, OpenAI, DeepSeek, xAI, Google Gemini and more are ready to pick, and so is any other OpenAI-compatible address. A ChatGPT plan can pay for chats through OpenAI's own sign-in ([list (ddecr_providers.14)](.chronicles_code/designs/ddecr_providers.md), [ChatGPT plan (ddecr_providers.17)](.chronicles_code/designs/ddecr_providers.md)).
- **On your own computer:** KoboldCpp, llama.cpp, LM Studio, Ollama, TabbyAPI and text-generation-webui.
- **A model for each job:** the story, party members, pictures, guided writing and speech can each use their own connection.
- **Side by side, within your limits:** when a provider refuses, the app waits, retries and lowers its pace, then speeds up again ([generation (ddecr_chat.27)](.chronicles_code/designs/ddecr_chat.md)).
- **Usage:** tokens, cache hits, cost and timing of every call, to compare with the provider's own records ([usage (ddecr_providers.24)](.chronicles_code/designs/ddecr_providers.md)).

### Cards and settings

- **Universe cards:** instructions that can be switched on or off, scenarios, characters, lorebook, regex rules, gallery and tracked state ([writing cards by hand](server/docs/card-format.md)). Characters can bring their own instructions, rules and values too ([character parts (ddecr_party.22)](.chronicles_code/designs/ddecr_party.md)).
- **Ten universes to start with,** from a plain assistant to adventure, mystery and a tabletop game.
- **Guided writing:** turns a short brief into a universe, scenarios, greetings, a character or a lorebook that you review before saving. A lorebook can also be drawn from web pages and documents ([guided (ddecr_library.10)](.chronicles_code/designs/ddecr_library.md)).
- **Promptbook, quick replies and regex:** reusable instructions, text snippets with a `/shortcut`, and rules that change the request, the reply or only the display.
- **Settings in layers:** shipped defaults, then your profile, then the chat ([configuration (ddecr_storage.8)](.chronicles_code/designs/ddecr_storage.md)).

### Lorebooks

- **Triggers:** an entry can be always on, or fire by keyword, by relevance to the text, every few turns, or by chance, and entries can trigger each other. Each entry says where it may appear: the story, the party, or the universe.
- **Relevance:** word statistics find what keywords miss (BM25); a model that compares meaning can be added (embeddings).
- **Limits:** lore has a cap as a share of the context. Entries marked "ignore budget" always go in when they trigger.
- **Starred entries:** quick access to entries of the lorebook, and quick notes for one chat ([lore (ddecr_prompting.49)](.chronicles_code/designs/ddecr_prompting.md)).

### Party

- **Narrative:** members speak beside the narrator when their triggers fire, while they are in the scene, or when you ask them, and the universe can react afterwards ([party (ddecr_party.1)](.chronicles_code/designs/ddecr_party.md)).
- **Free-form:** you and the characters talk as equals, without a narrator. They answer you and each other until you pause or join in ([free-form party (ddecr_party.9)](.chronicles_code/designs/ddecr_party.md)).

### Pictures and speech

- **Pictures in the story:** made with `/image`, by the model, or every few replies, with versions, limits and galleries. They come from a provider or from Automatic1111, Forge, SD.Next, ComfyUI, SwarmUI or KoboldCpp ([images (ddecr_media.1)](.chronicles_code/designs/ddecr_media.md), [picture programs (ddecr_media.16)](.chronicles_code/designs/ddecr_media.md)).
- **Expressions and backgrounds:** a character's picture can follow the feeling of each reply, and the picture behind the chat can follow the place ([expressions (ddecr_media.21)](.chronicles_code/designs/ddecr_media.md), [backgrounds (ddecr_media.29)](.chronicles_code/designs/ddecr_media.md)).
- **Speech:** replies are read aloud by a speech connection or the browser's voices, with a voice for each speaker, and the browser can take dictation ([speech (ddecr_media.46)](.chronicles_code/designs/ddecr_media.md)).

### Commands and tracked state

- **Tracked state:** a card can track values such as stats or an inventory. Replies update them through commands, the current values return to the prompt every turn, and a card can bring its own layout to show them ([extensions](server/docs/extensions.md), [card layout (ddecr_library.19)](.chronicles_code/designs/ddecr_library.md)).
- **Commands:** slash commands, quick replies and rules on the reply run without another call to the model and can use [conditions and arithmetic (ddecr_chat.46)](.chronicles_code/designs/ddecr_chat.md) ([commands (ddecr_chat.34)](.chronicles_code/designs/ddecr_chat.md)).
- **Choices:** the model can offer answers as buttons under its reply; typing your own always works ([choices (ddecr_chat.57)](.chronicles_code/designs/ddecr_chat.md)).

### Library and sharing

- **Branch or go back:** continue from any turn in a copy of the chat, or take the same chat back to an earlier message.
- **Import and export:** universes, characters, lorebooks, promptbook entries, connections and chats, or your whole profile in one file. Cards can also be imported from a link. Shared files never hold your keys; only the profile file can, when you ask for it ([libraries and sharing (ddecr_library.1)](.chronicles_code/designs/ddecr_library.md)).
- **Backups:** made and restored in the app ([storage (ddecr_storage.1)](.chronicles_code/designs/ddecr_storage.md)).

### Look and windows

- **Made for reading:** several color sets, each light and dark.
- **Your own look:** fonts, sizes, spacing and custom CSS, saved under a name and shared as a file. You can also [copy the whole interface](docs/own-ui.md), change it and use it beside the original.
- **Simple first:** common controls are in view, and every other setting stays reachable.
- **Browsers:** older browsers that no longer get updates aren't supported by the default UI (it needs SharedWorker).

---

## Install

There is no download yet. For now you build the app yourself with the steps below, and you get a folder with one program to start.

### Windows or Linux computer

You need [Go](https://go.dev/dl/) 1.27.3 or newer and [Node.js](https://nodejs.org/) 22.12 or newer. The Windows script needs PowerShell 7.

1. **Prepare,** once and again after an update of this source:

   ```sh
   cd ui/nuxtui
   npm ci
   cd ../..
   ```

2. **Build** from the main folder:

   - Windows: `scripts/build.ps1 -Target windows-amd64`
   - Linux: `scripts/build.sh --target linux-amd64`

3. **Copy** the new folder, `dist/windows-amd64` or `dist/linux-amd64`, to where the app should stay, for example `C:\Chronicles Decree`.
4. **Start** `chronicles-decree.exe` (Linux: `chronicles-decree`) in your copy.
5. **Open** `http://127.0.0.1:8080` in the browser, create your account, and add a provider or a local model under Connections.

Your chats and cards are in the `data` folder beside the program. To update, build again, close the app, and copy the new files over the old ones; `data` stays.

If you started the app inside `dist` instead, building again keeps your `data` there and asks you to close the app first. Before you copy such a folder over another one, leave out its `data`, or it replaces the data in the other.

### Server at home

- **Docker:** a compose file and a guide for setup, HTTPS, backup and updates are in [packaging/container](packaging/container/README.md).
- **Linux without Docker:** the Linux folder has an installer that sets up a system service ([packaging](packaging/README.md)).

The first visit from another device asks for a setup code, which is in the program's log. Choose a password there too, unless everyone in your network may use the app.

### Optional: compression helper

Older turns can be shortened by a small helper program (LLMLingua-2) that needs Node.js 20 or newer: run `install_companion.cmd` (Windows) or `install_companion.sh` (Linux) in the app's folder, once per computer account; new versions of the app find it ([setup](companion/docs/setup.md)). The browser or a model of your choice can do the same if you turn that on. With none of them, older turns are sent in full or as summaries.

---

## Privacy and remote access

- **Your data stays with you.** Chats, cards and pictures are in the app's data folder. Story content is sent only to the providers and programs you connect. The app also downloads public lists of models and prices, and a small file from this repository with models that were tried.
- **Keys are encrypted** (AES-256) and never shown again after you save them. Backups contain what is needed to read them, so keep backups private.
- **One person or several.** By default the app is for one person and needs no password. With accounts turned on, everyone has their own chats, cards and keys.
- **Only this computer can open the app** (`127.0.0.1:8080`) until you change that. For a phone or another computer, use Server > Other devices. Without a password, everyone in your network gets in. It sets up a secure address (HTTPS) with a free DuckDNS name, your own domain or Tailscale, and opens nothing to the internet ([home access (ddecr_access.21)](.chronicles_code/designs/ddecr_access.md)).
- **Your own proxy or tunnel** works too. Set a password first, because a proxy on the same computer can make every visitor look local, and name the proxy in `http.trusted_proxies` ([security (ddecr_access.9)](.chronicles_code/designs/ddecr_access.md), [configuration (ddecr_storage.8)](.chronicles_code/designs/ddecr_storage.md)).

---

## How it works

Every reply needs a prompt: the text the model reads before it answers. Chronicles Decree builds it in the same order each time.

```mermaid
flowchart LR
    subgraph Prefix["Stays the same: providers can reuse it"]
        direction TB
        S["Instructions, scenario, characters, permanent lore"]
        H["The story so far: summaries, compressed turns, recent turns"]
        S --> H
    end
    subgraph Tail["Fresh for every reply"]
        direction TB
        T["Triggered lore, tracked values, closing instructions, your message"]
    end
    Prefix --> Tail -->|"Send"| LLM["Model"]
```

- **New turns are added at the end** of the part that stays the same. It is built anew only for a reason, such as an edit, a full context, or a provider that has forgotten it.
- **Nothing important is cut silently.** Instructions and your newest message always go in; if they do not fit, an error says what is too large. After them come the recent turns, then lore up to its limit, then older turns.
- **Older turns get shorter, not lost.** They are compressed in the background, when a compressor is set up, or replaced by a short summary that the model writes with each reply. The full text stays in the chat and can be searched.
- **Lore and cards are never shortened by themselves,** only when you ask, and you review the result.
- **You choose how much of this you want.** Simple settings pick the shares for you, Traditional sends plain history only, and Advanced lets you set everything.

Two tips:

- **You rarely want a model's full context.** Even if a model takes 1M tokens, long prompts cost more and models lose track of the middle. For most roleplay 32k to 64k is ideal, 24k or more is recommended, and 8k is the smallest supported size. A new connection starts at 64k or less. You can change it for a connection or for a single chat.
- **Switching to another model or provider in the middle of a chat costs a little extra.** If your provider gives a discount for text it has seen before, the next message is sent without it. After that the discount is back.

The details are in [prompting (ddecr_prompting.1)](.chronicles_code/designs/ddecr_prompting.md), [budgets (ddecr_prompting.23)](.chronicles_code/designs/ddecr_prompting.md) and [compression (ddecr_companion.1)](.chronicles_code/designs/ddecr_companion.md).

---

## For developers

The app is a Go server with SQLite files, a Vue interface in the browser, and an optional Node.js helper for compression. [ARCHITECTURE (ddecr_architecture.1)](.chronicles_code/designs/ddecr_architecture.md) shows how they fit together, and [tooling (ddecr_architecture.10)](.chronicles_code/designs/ddecr_architecture.md) covers builds and packages.

- `npm run dev` in `ui/nuxtui/` starts the interface at `http://localhost:5173` with a mock server. It does not use the Go server, and its data is lost on restart.
- `scripts/verify.ps1` (or `.sh`) checks the server and the interface.
- Browser tests are separate: `npm run smoke:browser` in `ui/nuxtui/` runs against the mock server (once before: `npx playwright install chromium`), and `npm run smoke:real` against the real one.

### Documentation

Designs say what each part is for, the rules it keeps and how it works today. They are Markdown files in [.chronicles_code](.chronicles_code/), which [Chronicle Code](https://github.com/knaces/chronicles_code) shows as linked entries; the [map](.chronicles_code/designs/ddecr_map.md) names which covers what.

| Looking for | Go to |
|---|---|
| Design principles, product decisions and their reasons, terms | [principles](.chronicles_code/designs/ddecr_principles.md) |
| How the parts fit together | [architecture](.chronicles_code/designs/ddecr_architecture.md), [map](.chronicles_code/designs/ddecr_map.md) |
| **Prompt building (scroll)**: order, budgets, cache, lore | [prompting](.chronicles_code/designs/ddecr_prompting.md) |
| **Writing cards by hand**: every field, storage, regex rules | [card-format](server/docs/card-format.md) |
| Every other server part | [chat](.chronicles_code/designs/ddecr_chat.md), [party](.chronicles_code/designs/ddecr_party.md), [library](.chronicles_code/designs/ddecr_library.md), [media](.chronicles_code/designs/ddecr_media.md), [providers](.chronicles_code/designs/ddecr_providers.md), [storage](.chronicles_code/designs/ddecr_storage.md), [access](.chronicles_code/designs/ddecr_access.md), [extensions](server/docs/extensions.md) |
| The interface: behavior, layout, look, sync | [what each screen does](.chronicles_code/designs/ddecr_uibehaviour.md), [shell and visual rules](.chronicles_code/designs/ddecr_uishell.md), [layers and sync](.chronicles_code/designs/ddecr_uiinternals.md) |
| The compression companion | [companion/README.md](companion/README.md) |
| What is planned or open | [backlog](.chronicles_code/plans/backlog.md) |
| **How to do things**, for players: the guide of the app (profile menu > Help / Guide) | [guide](ui/nuxtui/src/guide/en/README.md) |
| Making your own interface, step by step | [docs/own-ui.md](docs/own-ui.md) |

| Generated lists (routes, database, defaults, tests) and card examples | [docs/generated/](docs/generated/) |

---

## License

[AGPL-3.0](LICENSE): anyone may use, change and share the app. Whoever shares a changed version, or lets others use one over a network, must offer them its source under the same license. Each build comes with the licenses of the code and data by others in it (`THIRD_PARTY_NOTICES.txt`).

---

## Plans

Open points and ideas are in the [backlog](.chronicles_code/plans/backlog.md), with longer notes in [docs/plans/](docs/plans/).
