# Chronicles Decree

Chronicles Decree is an LLM chat system engineered with focus for long-form interactive narratives and world-building. It pairs a Go backend and SQLite storage with a browser-based interface, supporting both single-user local setups and multi-user deployments.

**Scope:** Conceptual user overview and architectural guide. Current technical contracts live in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [docs/subsystems/](docs/subsystems/); machine-generated facts (routes, schemas, defaults, components) live in [docs/generated/](docs/generated/).

> **Status Note:** Chronicles Decree is in active early development. Core systems are usable, though some workflows and UI edges are still being polished.

---

## Core Design & Architecture

### Why Chronicles Decree?

Chronicles Decree avoids fragmented plugin ecosystems in favor of a unified foundation—engineered to keep long-form narratives fast, affordable, and coherent without sacrificing flexibility where it matters.

- **One Flexible, Scope-Agnostic Card:** A single, modular Universe Card structure adapts to a 1-on-1 character chat, a focused scene, or a sprawling world simulation. Traditional character cards are generalized into a unified hierarchy: **Base Instructions** (the core anchor—whether a single character, a scene, or an entire world) → **Selectable Scenarios** (modular overlays that shift setting, rules, or scale) → **Greeting Variants** (curated openings), bundled with lorebooks and an optional cast. One shape supports 1-on-1 chats and sprawling multi-character simulations alike.
- **Built-In Cache Stability (ScrollCache):** Standard sliding-window frontends cache fine until the context limit hits—at which point every new turn shifts the window and invalidates the entire prefix, while dynamic lore injections break caching mid-stream and bolted-on chunking extensions act as clunky patches. ScrollCache designs the prompt layout around prefix stability from the ground up, appending new turns and triggered lore into an open margin and rolling up history in deliberate batches so cache hits stay high, keeping costs and response latency low even in long sessions.
- **Two-Tier Memory That Prevents Context Bloat:** Instead of dumping raw history into the prompt until the LLM loses the plot, Chronicles Decree actively shapes older context by distance:
  - **Mid-Range Compression:** Tightens recent-but-aging turns to trim filler tokens while keeping dialogue, names, and formatting intact.
  - **CoT Summaries for Older History:** Condenses distant turns into structured state snapshots so the model retains long-term continuity without getting lost in text bloat.
- **Decoupled Multi-Connection Routing:** Main universe narration, individual party members, and image generation run asynchronously on independent connection profiles—letting you mix and match providers, models, and parameters per task without blocking chat flow unless there is narrative flow needs.
- **Cohesive Story Tools Built In:** Lorebooks, regex triggers, a per-chat party roster, background image generation, timeline branching, history search, sharing bundles, and a payload inspector all share one unified data model instead of fragile third-party extensions.
- **Local-First & Multi-User Ready:** Keeps all stories, cards, and media stored locally on your server while scaling cleanly from a private single-user setup to multi-user spaces with accounts, invitations, and admin controls.

### System Topology

```text
Browser (Lit SPA + Optional Local ONNX Compression)
  │  REST + SSE
  ▼
Go Server ───► Provider APIs (Chat, Images, Models)
  │        └─► Optional Python Companion Sidecar (LLMLingua-2)
  ▼
SQLite (WAL Mode): System DB + Profile DB per Account + Chat DB per Session
```

- **Server:** Go backend serving static assets, REST/SSE endpoints, and SQLite3 databases (`WAL` mode) with zero browser-side database duplication. Multi-user mode adds accounts, sessions, invitations, profile spaces, and admin controls.
- **Interface:** Vite + Lit single-page application featuring a workspace-dockable layout and client-side `@huggingface/transformers` ONNX execution.
- **Companion Server (Optional):** Python sidecar running `LLMLingua-2` for server-side background compression when browser execution is unavailable or offloaded.

### Recommendations & Notes
- **Context Window:** Requires an **8K** minimum context window, performs well at **16K+**, and hits its sweet spot in the **32K–48K** range.
- **Central Thread Model:** Built around a single primary narrative stream (the Universe/Main thread). Party companions participate natively inside that flow rather than acting as isolated peer-to-peer chat channels.
- Take advantage of the connections profile but it can break cache if changing models or reasoning level. Highly recommend naming things like `GLM 5.3T Normal` and `GLM 5.3T Creative` when they share base settings but different preset config

---

## Installation & Security

### Download & Run
1. Download the release build archive for **Linux** or **Windows**.
2. Extract the archive and launch the Chronicles Decree server binary.
3. Open the local web interface URL printed in the terminal. *(Detailed installation and CLI flag guides will be added as builds stabilize.)*

### Privacy & Remote Access
- **Local-First Privacy:** All chats, cards, media, and databases stay locally on your server. Data is sent only to the LLM and image provider APIs you explicitly configure.
- **Remote Connections:** Basic authentication and session controls are built in. When accessing your server remotely across devices, route traffic over a private mesh VPN or tunnel such as **Tailscale** or **NetBird**.

---

## ScrollCache & Memory Pipeline

### How ScrollCache Works
- **Compacted Scroll Base:** Freezes your static instructions, active scenario, baked lore, CoT summaries, and older history into an immutable prompt prefix to maximize provider prefix-cache hits.
- **Living Append Margin:** On normal turns, newly aged verbatim turns and newly triggered static lore append cleanly to the bottom of the cached prefix without invalidating earlier tokens.
- **Rebuilt Volatile Tail:** Single-turn probability rolls, user volatiles, recent verbatim turns (`MRT`), your current message, and post-instructions attach dynamically at the very end on every request.
- **Smart Rebuild Triggers:** A full prefix re-bake occurs only when static lore is edited, the provider cache TTL expires (e.g., idle gap > 5 minutes), turns since last rebuild hit the threshold (`RBT`), or the payload approaches the max context window (`MCW`).

#### Normal Turn Flow (Cache Hit + Margin Append)
```mermaid
flowchart LR
    subgraph TurnInput ["Turn Start (Cache Valid)"]
        direction TB
        PREV(["Previous LLM Response"])
        PROMOTE["1. Push response to MRT<br/>2. Promote aged MRT turn & new static lore to Append Margin"]
        PREV --> PROMOTE
    end

    subgraph CachedPrefix ["CACHED PREFIX (Base Locked, Margin Appended)"]
        direction TB
        subgraph Static ["1. Static Anchor (Cache Hit)"]
            S1["Instructions & Card -> Scenario -> Party & Baked Lore"]
        end
        subgraph Scroll ["2. Scroll Context Window (AT Budget)"]
            direction TB
            SC1["Summary Head (S) -> Compressed Middle (C) -> Verbatim Base (V)"]
            SC2["Living Append Margin (R Headroom)<br/><i>+ Promoted turns & newly triggered lore</i>"]
            SC1 --> SC2
        end
        Static --> Scroll
    end

    subgraph RebuiltTail ["REBUILT EVERY TURN (Detached & Re-attached)"]
        direction TB
        subgraph Transient ["3. Transient Data"]
            TR1["Probability Rolls & Single-Turn Refs"]
        end
        subgraph Volatile ["4. Volatile Tail"]
            V1["User Volatiles -> Recent Verbatim Turns (MRT) -> Current Turn -> Post-Instructions"]
        end
        Transient --> Volatile
    end

    PROMOTE --->|"Append to Margin"| SC2
    CachedPrefix --->|"Attach Tail"| RebuiltTail
    RebuiltTail -->|"Emit Payload (<= MCW)"| LLM(["LLM Provider API"])
    RebuiltTail -.->|"Overflow (> MCW)"| REBUILD(["Trigger Rebuild Flow"])
```

#### Rebuild Flow (Prefix Regeneration)
```mermaid
flowchart LR
    subgraph Triggers ["Rebuild Triggers (Bake Checkpoint)"]
        direction TB
        T1["New / Dirty Static Lore"]
        T2["Idle Gap > 5m (Cache TTL)"]
        T3["turnsSinceRebuild >= RBT"]
        T4["Payload + Pending > MCW"]
    end

    subgraph CachedPrefix ["RE-BAKED PREFIX (Full Prefix Regeneration)"]
        direction TB
        subgraph Static ["1. Static Anchor (Re-baked)"]
            S1["Instructions & Card -> Scenario -> Party & Baked Lore"]
        end
        subgraph Scroll ["2. Scroll Context Window (Windows Slid)"]
            direction TB
            SC1["Summary Head (S) -> Compressed Middle (C) -> Verbatim Base (V)<br/><i>(Folded prior margin & slid to AT budget)</i>"]
            SC2["Living Append Margin (R Headroom)<br/><i>Reset / Empty Headroom</i>"]
            SC1 --> SC2
        end
        Static --> Scroll
    end

    subgraph RebuiltTail ["REBUILT EVERY TURN (Attached to Fresh Prefix)"]
        direction TB
        subgraph Transient ["3. Transient Data"]
            TR1["Probability Rolls & Single-Turn Refs"]
        end
        subgraph Volatile ["4. Volatile Tail"]
            V1["User Volatiles -> Recent Verbatim Turns (MRT) -> Current Turn -> Post-Instructions"]
        end
        Transient --> Volatile
    end

    Triggers --->|"Compact, Slide Windows & Bake"| CachedPrefix
    CachedPrefix --->|"Attach Tail"| RebuiltTail
    RebuiltTail -->|"Emit Fresh Payload (<= MCW)"| LLM(["LLM Provider API"])
    RebuiltTail -->|"If > MCW: Error if trim/compact hits limit"| CachedPrefix
```

### Two-Tier Memory Compression & State Tracking
- **Background Narrative Compression (LLMLingua-2):** Older messages are tightened asynchronously in the background—removing filler tokens while preserving formatting, dialogue quotes, and proper names. Compression runs locally in your browser via ONNX by default (with automatic server sidecar fallback) and falls back seamlessly to verbatim text if a rebuild occurs before compression completes.
- **Inline Scene Tracking (`<preplan>`):** At the beginning of each reply, the model logs a concise telegraphic snapshot of locations, active characters, inventory shifts, and timers. This block is hidden from the chat transcript and stored as a durable summary so long stories retain continuity after raw turns scroll out of context.
- **Ranked History Search:** Built-in ranked search lets you query past story events across long sessions without manually scrolling through hundreds of turns.

---

## Key Features

### Providers, Connections & Async Request Pooling
- **Two-Layer Configuration (No Duplicated Keys):**
  - **APIs** define provider credentials (protocol, base URL, auth, headers, and master concurrency caps).
  - **Connections** bind specific capabilities on top of an API (chat, image, compression, guided generation), including model ID, tokenizer, generation parameters, and per-profile concurrency. One API can back multiple chat and image connections simultaneously.
- **Provider Presets & Metadata Enrichment:** Includes presets for OpenAI-compatible endpoints, KoboldCpp native, OpenRouter, and NanoGPT. Model catalogs are enriched daily from a cached LiteLLM metadata snapshot (with offline fallback) to surface context limits, output caps, pricing, vision flags, and reasoning support.
- **Token Counting:** Uses exact BPE tokenizers (`cl100k_base` / `o200k_base`) per connection, falling back to rune counting for unknown encodings.
- **Adaptive Concurrency & Async Execution:** Long-running tasks like image generation never block chat streaming. Traffic is isolated into adaptive pools per `(base URL, account, model, provider)` tuple—enforcing strict 1-in-flight limits per entity, backing off automatically on HTTP 429 rate limits, and probing upward to recover throughput.

### Universe Cards & Data Scopes
- **Modular Instruction Blocks:** Cards support toggleable instruction and post-instruction blocks with preset defaults, plus **Required** blocks that remain locked on across sessions.
- **Scenario Switching:** Selecting a scenario applies custom scene instructions, visual `image_style` biases, and curated greeting variants without duplicating the base card.
- **Bundled Assets & Regex:** Cards package their own default character cast, image galleries, and per-chat toggleable regex text-processing rules.
- **Four-Tier Configuration Hierarchy:**
  1. **Application:** Global bootstrap settings and base prompt definitions (`defaults/configs`, `defaults/defines`).
  2. **Static:** Shared universe/character templates, universe lorebooks, and reusable Promptbook supplements (`instruction` static or `post` volatile tail scoped to `user`, `party`, or `universe`).
  3. **User:** Personal default settings and reusable User Lorebooks. Resetting your profile (*Settings -> Profile*) restores starter content while preserving your API credentials.
  4. **Chat:** Session-specific overrides, chat lorebooks, and active party rosters.

### Lorebooks & Starred Entries
- **Rule-Based Entries:** Only a `description` is required. Entries without trigger conditions act as **Always-On** context; adding keywords, turn cadences, BM25/semantic matching, or probability rolls makes them conditional.
- **Three Active Scopes:** **Chat** (session-specific), **Universe** (tied to the active card), and **User** (reusable books attached via `lorebook_refs`), plus an aggregate `/lorebooks` view.
- **Cache-Safe Placement & Recursion:** Static and matched entries append cleanly to the ScrollCache margin without breaking cached prefixes, while probability and transient entries sit in the late transient block ordered by priority. Matched entries can recursively trigger connected lore up to `recursion_max` with loop protection.
- **Starred Lore Shortlist:** Pin up to 24 important lore entries per chat via the **Starred** overlay (`+ new note` creates an immediate every-turn transient note). Starring static entries warns before pinning, as edits inject an update directive into the volatile tail.

### LLM Party (Multi-Character Companions)
- **Per-Chat Roster:** Build a custom party for any session (`Member 0` is always the user) from Universe card casts, personal characters, or shared imports.
- **Generation Modes:** Run active party members sequentially, in parallel, or in a **Consolidated Group Turn** that generates all companion responses in a single API call to save tokens and preserve cross-character cohesion.
- **Normal vs. Sticky Scene Mode:** In *Normal* mode, companion triggers evaluate independently each turn. In *Sticky* mode, characters track whether they are actively "onstage"—entering via name mentions or toggles, chiming in via turn cadence or probability rolls while present, and stepping offstage when dismissed.
- **Flexible Universe Reactions:** Configure the main Universe narrator to react to party members immediately (individually or batched) or alongside your next message. Companions can share the Universe's model to maximize prompt caching or use dedicated connections.

### Image Generation & Prompt Commands
- **Non-Blocking Direct & Two-Stage Generation:** Supports direct text-to-image (`/image <prompt>`), multimodal context-to-image, and two-stage context-to-prompt-to-image (`/img <focus|text>`, where focus supports `free`, `blank`, `env`, `user`, `npc`, `active`, or custom instructions).
- **Prompt Macros & Metadata Commands:** Built-in commands (`/party`, `/db get|set`, `/lastreply`) and macros (`{{user}}`, `{{universe}}`, `{{party}}`, `{{allparty}}`, `{{allnotuser}}`, `{{self}}`, `{{image_model}}`). An optional `<db>` action toggle lets the model read or update committed reply summaries directly.
- **Style Precedence:** `Built-in defaults` → `user.config.image` → `active scenario image_style` → `image target connection` → `chat override`.
- **Image Lab:** *Debug -> Images* provides a sandbox for testing direct and two-step prompts and inspecting job queues.

### Identity, Branching & Sharing
- **Collision-Safe Identity Prefixes:** Created universes and characters receive a UTC date-code prefix (`base36((YY*366)+dayOfYear)` + optional slot `[0-9@A-Z]`, e.g., `7L7_Mira`, `7L70_Mira`) as their storage key while displaying clean names in the UI.
- **Non-Destructive Chat Branching:** Branch any story from a specific turn (`POST /chats/{id}/branch`) to copy settings, history, party members, chat lore, starred notes, and images into an independent timeline.
- **Portable Sharing Bundles:** Export and import single entities via JSON bundles or package universes/characters with bundled casts and image assets into `tar.zst` archives (with `skip`, `overwrite`, and `copy` collision modes). Secrets and API keys are never exported.

---

## Roadmap & Future Explorations
- **Shorthand Macros:** Compact dice and roll syntax (e.g., `/d{{base}}` as shorthand for `/roll d{{base}}`).
- **Voice Integration:** Text-to-Speech (TTS) playback and Automatic Speech Recognition (ASR) voice input.
- **Specialized Concurrent Trackers:** Dedicated background connection slots using post-prompt instructions and regex parsing to track inventory, goals, and relationships without affecting main narrator reasoning.
- **Optional Web Search Pulling:** Controlled external search lookups for grounded settings.
- **Alternate Modes:** Exploring dedicated workflows for guided novel writing and equal-weight peer-to-peer party chat.

---

## License

Chronicles Decree is licensed under the **PolyForm Noncommercial License 1.0.0**.
Incorporated third-party components retain their original licenses, including `react-mosaic` and `BlueprintJS` under the **Apache License 2.0**.