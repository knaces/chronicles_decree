## ScrollCache
Prefix-Pinned Sliding Window with Amortized Compaction (ScrollCache)
An append-only prefix caching architecture designed to preserve byte-identical KV-cache prefixes (Static + Scroll) across consecutive turns. Instead of shifting token indices on every turn—which invalidates provider prompt caches—the engine pins a compacted Scroll Base (Summary [S] -> Compressed [C] -> Verbatim [V]) and appends promoted turns and newly triggered persistent lore into a bounded Append Window (R). On each turn, Transient (probability rolls) and Volatile (MRT recent turns + post-instructions) tails are detached, rebuilt, and re-attached below the append window. Full window slide and compaction occur only when R exhausts (total_tokens + pending > MCW), turnsSinceRebuild >= RBT, static definitions mutate, or idle time exceeds the provider cache TTL (>5m).

Summary (owner page: `docs/subsystems/prompting-scroll.md`, P3):
- One MCW per chat (`context.settings.max_tokens` -> connection `context_size` -> 48000); the emitted payload never exceeds it.
- Hard blocks are subtracted first (INSTRUCT -> CT -> MRT -> LB) and `AT = max(0, MCW - hard)` splits into R (append headroom), V (verbatim), C (compressed), S (summary residual) from `user.scroll.budget` (Simple / Traditional / Advanced).
- Lore is soft. When the hard blocks do not fit, non-`ignore_budget` lore is trimmed first, then up to half the recent rounds; only INSTRUCT+CT or untrimmable ignore-budget lore hard-fail. `AT = 0` warns (every turn rebuilds). `allow_lore_overage` relaxes the lore budget, never MCW.
- Rebuild only on: unbuilt/dirty, a >5 min activity gap, `turnsSinceRebuild >= RBT`, or `total_tokens + pending > MCW` (the new user message included). Otherwise the pull is an append: the static prefix stays fixed, new turns and triggered lore are added within the append budget, and a deferred reference is simply skipped - it never forces a rebuild.
- Payload order is cache-critical and fixed: static (card instructions -> card example -> promptbook -> scenario -> chat defines -> party cast -> baked references) -> scroll (summary head -> compressed middle -> verbatim base -> living appends) -> transient (transient/probability references) -> volatile (action writer -> newest turns -> post instructions -> final instruction). One ordered contributor list owns it.
- Per-entry triggers: cadence -> keyword -> score (pass 0 only) -> probability (at most one roll per pull; already-transient entries roll first). Recursion is keyword-only, and each pass scans text activated by earlier passes.
- Cache identity = base URL + secret account + model. `prompt_cache_key` derives from the prefix; `previous_response_id` is reused only while its recorded prefix hash matches, and is dropped on TTL expiry. Specialized reactions and image textgen use no provider ids.










## Managed Asynchronous LLM Request System
- **Connection Profiles:** Decouples inference presets (model, `max_context`, temperature, sampling params) from underlying API credentials, enabling atomic preset switching and clean profile referencing.
- **Non-Blocking Execution:** Dispatches background workloads (e.g., image generation, background compression) asynchronously without blocking the active turn loop.
- **Hierarchical & Adaptive Concurrency Control:**
  - **Static Caps (Configured):** Enforces tiered semaphore limits across global API master caps, per-Connection Profile limits, and a strict mutex (`max = 1`) per user, universe, or party member.
  - **Adaptive AIMD Throttling:** Maintains isolated worker pools keyed by `(base_url, account_secret, model, provider)`—reactively backing off concurrency upon `429`/rate-limit signals and incrementally probing upward to recover sustainable throughput.
  
  
  
  
  
  
  
  
## Architectural Focus
- **Scope-Agnostic Instruction Hierarchy (`Base` → `Scenario` → `Greeting`):** Generalizes character cards into a composable three-tier instruction model: `base_instruction` (the core entity, ruleset, or world—supporting classic single-NPC cards natively) → `selectable_augment_instructions` (Scenario overlays that shift context or scale scope between micro and macro) → `selectable_first_message` (Greeting variants ranging from dialogue hooks to full entry events).
- **Cache-Optimized Context Pipeline:** Minimizes required `MCW` while maximizing provider KV-cache hit rates via a deterministic payload layout driven by three memory tiers: **ScrollCache** (prefix-pinned append window), background **Compression** (mid-term history), and **CoT Summaries** (long-term history).
- **Asynchronous Multi-Profile Execution:** Decouples workload routing across independent Connection Profiles—allowing main Universe generation, individual party members, background workers, and image generation to execute concurrently across distinct models, endpoints, and rate-limit pools.





## System Constraints & Design Notes
- **Context Window Sizing:** `8K` hard floor (`MCW`); `16K+` recommended baseline; `32K–48K` optimal target range for balancing ScrollCache append headroom against summary/compression overhead.
- **Session Topology:** Centered on a single primary orchestration thread (`Universe` main chat), with `Party` members modeled as secondary sub-agents/contributors inside the primary flow rather than equal-class multi-room participants.


## Dual-Engine Narrative Compression & Summary Pipeline

### 1. Async Mid-Tier Compressor (`LLMLingua-2`)
A non-blocking background worker compresses historical turns via LLMLingua-2 and persists the output to the database. If a `rebuild_payload()` compaction runs before a turn finishes compressing, the engine gracefully falls back to the raw verbatim turn.

- **Configurable Parameters:**
  - **Compression Rate:** Default `0.65` (configurable; valid operating range `0.55`–`0.80`).
  - **Force Tokens:** Preserves structural formatting and entity anchors (`\n`, `"`, `'`, `` ` ``, `*`, `:`, plus active character names; user-extensible).
- **Execution Backends (512-token model window per chunk):**
  1. **Client-Side Worker (Primary):** Runs in-browser via `@huggingface/transformers` (ONNX) using `microsoft/llmlingua-2-xlm-roberta-large-meetingbank` unless disabled.
  2. **Server-Side Worker (Fallback):** Runs in a low-priority background process via `Hugot` (ONNX Runtime) using `danielfcramos/llmlingua-2_onnx-output-quantized`.
- **Scroll Allocation (`C` Bucket):** During `rebuild_payload()`, after the Verbatim (`V`) budget is filled, compressed turns populate the middle history tier (`C`) until its allocation cap is reached.

---

### 2. Front-Loaded CoT State Anchor (`<preplan>`)
Generated inline by the primary LLM at the start of every response, `<preplan>` acts as a zero-overhead Chain-of-Thought steering block that locks scene continuity and tracks state without narrative drift. A provider post-processing rule (`preplan_summary`) strips the tag from user-visible output and writes the captured state directly to the turn's summary field (`/lastreply field=summary text=$1`).

- **Scroll Allocation (`S` Bucket):** After Verbatim (`V`) and Compressed (`C`) tiers reach capacity during a rebuild, `<preplan>` summaries fill the remaining long-term history head (`S`) at ~50–100 tokens per entry.
- **System Prompt Directive:**
  ```text
  Chain-of-Thought
  Before generating any response, you MUST open a <preplan> block and update the scene state using strict, high-density telegraphic shorthand. Do not use full sentences, filler words, or conversational prose.

  Use this exact format:
  <preplan>
  LOC: Location | ACTORS: Name, Name | CHANGES: +Item, -Item | CLOCK: Timer
  </preplan>

  CRITICAL: The <preplan> block must be under 30 words total. Proceed to the main response only after closing the tag. Use telegraphic shorthand (fragments, dropped articles, abbreviated recurring names, Unicode/ASCII symbols) unless ambiguity risk exists.
  ```
  
## Universe Cards (Architecture & Storage Spec)
### Storage & Media Layout
- **Database Schema (`profile.db`):** `universe` rows store the core card JSON (excluding cast); `universe_character` rows store the universe-local cast separately.
- **Media Indexing:** Gallery images (`<data>/media/universe/<id>/<batch>/`) and character avatars are indexed together in the profile `media` table.

### Instruction & Scenario Schema
- **Instruction Blocks:** Both instruction and post-instruction sets define `default_toggle` (initial per-chat state) and `required` (server-enforced lock preventing per-chat toggle overrides).
- **Scenarios:** Single-select overlays that bundle scenario-specific instruction/post-instruction text, an `image_style` override, and selectable greeting messages.

### Authoring & Rule Scoping
- **Raw Multiline Strings:** Card prompt fields support `<<< ... >>>` delimiters in place of escaped JSON strings, allowing raw quotes, backslashes, and newlines.
- **Decoupled Supplements & Regex:** Cards contain no promptbook references; prompt supplements live in the profile promptbook. Regex rules live in either `user.config.regex` (profile-wide) or the card's `regex` field, split into:
  - `to_provider`: Outbound request patching (supports targets, block groups, and newest-first `older_than` turn offsets).
  - `from_provider`: Saved response transforms (supports optional boundaries and `capture_once`), overridable per chat via `regex.disabled` rule IDs.

### Catalog Import & Profile Lifecycle
- **Explicit Catalog Import:** `defaults/universe/<Name>/` (`<Name>.json` preferred; legacy `universe.json` supported) acts as a read-only shipped catalog. Entries enter `profile.db` only via explicit import (starter/reload picker or bundle import)—never via automatic directory scanning on startup.
- **Profile Reset (`POST /profile/reset`):** Triggered via *Settings -> Profile*; wipes chats, universes, characters, promptbooks, lorebooks, quick replies, prompt overrides, and media, then re-seeds shipped defaults. Preserves API connections, secrets, and account state unless `clear_connections` is explicitly passed.



## Unified Lorebook Architecture

### 1. Entry Schema & Defaults
Canonical template: `defaults/universe/template.json`. Entries are keyed by rule name (`description` required; all other fields optional with defaults; missing `keyword` defaults to empty, making an entry with no trigger conditions **always-on**).

- **Core Flags & Ordering:** `enabled` (default `true`), `transient` (default `false`), `priority` (default `1000`), `ignore_budget` (default `false`).
- **Evaluation Bounds:**
  - `turn_type`: `user` | `universe` | `any` (default `user`).
  - `match_turns` (default `4`), `match_token_window` (default `2000`).
  - `on_turn_count`: triggers every `N` turns (`0` disables; `1` is explicit every-turn spelling).
- **Match Methods:**
  - `keyword`: `{ list, fuzzy }` — exact match; fuzzy uses exact match for `<5` chars, Levenshtein (`>= 0.85` similarity) for `5+` char single words, and sliding-window Token Set Ratio for multi-word phrases.
  - `score_match`: `{ k, b, tk }` (BM25) plus preliminary vector matching (evaluated on pass `0` only).
  - `probability`: `0–100` roll (at most once per entry per pull).
- **Recursion Controls:** `scope` object containing `{ chat, instructions, active_party, lorebooks, recursion_max, recursion_only }`.

### 2. Storage Scopes & Attachment Rules
One manager and unified API across scopes:
- **G1 — Chat:** `Chat_[ID].db` (`lorebook` table, name-keyed JSON spec rows). Automatically active for that chat.
- **G2 — Universe:** `lorebook` map inside the universe card row (one automatic book per universe name). Automatically active when using that universe.
- **G3 — Global:** Reserved for a future global book.
- **G4 — User:** `profile.db` (`lorebook_book` metadata + `lorebook` entries); multiple named user books per profile. Only books listed in the chat's `lorebook_refs` resolve into that chat's prompt.
- **Aggregate Index:** `/lorebooks` provides the cross-scope view across user, universe, and chat books.

### 3. Evaluation, Recursion & Placement Pipeline
1. **Master Gate:** `enabled` is the sole hard gate; disabled entries are skipped immediately.
2. **Trigger Precedence (First Match Wins):** Evaluated in OR order: `on_turn_count` cadence → `keyword` (exact + fuzzy) → `score_match` (BM25/vector, **pass 0 only**) → `probability` (at most **one roll per pull**; if an entry is already `transient`, its probability roll runs first and skips keyword/score work when triggered). Entries with no conditions configured are always-on. Once matched, an entry is never re-tested in the same pull.
3. **Scoped Scanning & Recursion:** Methods inspect text bounded by `scope`, `turn_type`, `match_turns`, and `match_token_window`. Recursion (`scope.lorebooks`) is **keyword-only** across passes, each scanning text newly activated by prior passes up to `recursion_max` (enforcing `recursion_only` minimum depth and a cycle guard against re-matching).
4. **Prompt Placement:**
   - Non-transient always-on and matched entries bake into `# References` on full rebuild, or append to the Scroll block between rebuilds.
   - `transient: true` entries and probability-triggered entries emit into the late transient block (sorted by `priority`) to keep the cached prefix untouched.

### 4. Output Formatting & REST API
- **Grouped Format (`# References`):**
  ```text
  # References
  ## G1
  ### R1
  {data}

  ### R2
  {data}

  ## G3
  ### R23
  {data}
  ```
  
## LLM Party Subsystem Architecture

### 1. Membership & Data Separation
- **Roster & Sources:** Party membership is scoped **per chat** (`member 0` = User). Character cards can be imported from Universe card templates, created locally, or imported from external user bundles.
- **Block Routing:** Character `personality`/`example` and universe `example`/`party_example` populate party-specific prompt blocks; `description`, `notes`, and `entries` remain `G5` lore.

### 2. Append-Only Instruction Resolution
Resolution order is strictly additive: **Shipped Base → Profile → Chat/Party Overrides**. Universe and character cards never contribute party system instructions, and base formatting constraints cannot be stripped.
1. **Base (`defaults/defines/instructions.json`):** `user.party_generation` and `user.universe_generation` supply top instructions (`single`, `group`, `single_sticky`, `group_sticky`), wrappers, pacing, and post-instructions.
2. **Profile (`user.config.*`):** `user.config.party`, `user.config.party_generation`, and `user.config.universe_generation` append profile-level instructions and connection defaults.
3. **Chat / Party Overrides:** Per-chat appends applied last.

### 3. Payload Routing & Cache Strategy
Party generation and Universe generation execute as separate pipelines (authoritative block order and cache identity tracked in `party-generation.md` and `scrollcache-identity.md` pending consolidation into `prompting.md`).

- **Party Generation Payloads:**
  - **Piggyback Mode (Default on Shared Connection):** When running on the Universe connection identity `(base_url, account_secret, model)` with `party_specialized.enabled = false`, party calls piggyback the cached scroll prefix:
    `party_generation.(single|group)[_sticky]` → `[party_personality] + [party_example]` → `triggered_lore` → `cached_scroll (minus last 4 continuous turns)` → `post_instruct_piggyback`.
  - **Specialized / Separate Connection Mode:** Using a distinct connection—or explicitly setting `party_specialized.enabled = true` on the Universe connection (deliberate cache break)—switches to the short, history-only payload bounded by `context_size` (`MCW`) or the `party_specialized` window:
    `party_instructions` → `triggered_lore` → `bounded_history` → `post_instruct`.
- **Universe Party-Response Payloads (`universe_response`):**
  - **Connection Override:** Optional profile-level override (`profile` default + per-universe `universe_override` row; never stored in universe cards or shipped defaults). Reuses the Universe scroll cache by default; a distinct connection or `party_specialized.enabled` selects the short bounded payload.
  - **Reaction Modes (`individual` | `grouped`):** Wraps party output in `universe_generation.party.header/footer`, followed by `party.pacing`, `party.post_instruct`, and `universe_generation.party.final_instruct` (whereas user replies use `universe_generation.user.final_instruct`).
  - **Deferred User-Bundled Mode (`universe_response=user`):** Skips separate reaction calls. Pending party turns inject transiently before the user turn, `party.post_instruct` prepends to user post-instructions, and `party.pacing` is omitted.

### 4. Triggers & Turn Execution
- **Execution Modes:** `individual` (concurrent or sequential per-member calls) or `grouped` (single consolidated call for all triggered members).
- **Trigger Evaluation (`normal` vs. `sticky`):**
  - **`normal`:** Triggers evaluate independently each turn (`on_turn_count` [0 = off, 1 = always, 2+ = interval across universe-only / full-round / any-turn], `probability`, one-shot name/nickname `keyword`, or persistent keyword/manual `toggle`).
  - **`sticky`:** Tracks `state.present` as scene state. Name/nickname keywords or manual toggles bring a member onstage; `on_turn_count` and `probability` fire only while onstage; user dismissal, manual toggle-off, or an `OFFSTAGE` output moves them offstage.
- **Output Parsing Contract (`<turn>` XML):**
  - Both single and grouped calls emit `<turn character="Name">...</turn>` blocks (free-text single replies without tags are accepted for legacy compatibility).
  - An empty `<turn>` block denotes silence (no turn committed). `OFFSTAGE` inside a block sets `state.present = false` in `sticky` mode (ignored in `normal` mode).
```text
<turn character="Name">
-Physical actions or expressions* "Spoken dialogue."
</turn>
<turn character="Second Name">
-Physical actions* "Spoken dialogue."
</turn>
```

```mermaid
flowchart TD
    User["User Input (Trigger Commit)"] -->|"Commit Pending & Current"| History[("chat_history")]
    User -->|"Generate Main Reply"| UMR["Universe Main Reply"]

    UMR -->|"Just User"| User
    UMR -->|"With Party"| PartyGen["Party Generation<br/>(Individual or Consolidated Group)"]

    PartyGen --> PendingReplies["party_pending_replies"]

    PendingReplies -->|"universe_response = individual"| UPR["Universe Individual Reactions"]
    PendingReplies -->|"universe_response = grouped"| UPRG["Universe Grouped Reaction"]
    PendingReplies -->|"universe_response = user (Deferred)"| Inject["Transient Injection Before Next User Turn"]

    UPR & UPRG --> PendingHist["pending_chat_history<br/>(Held Until Next User Turn)"]
    PendingReplies -->|"No Direct Reaction"| PendingHist
    PendingHist -->|"Next Turn Commit"| History
    Inject --> User
```



## Deployment (Linux)
- Static Go binary (`CGO_ENABLED=0`); the target needs no compiler, Node, or SQLite libraries at runtime.
- Build natively with `scripts/build.sh --target linux-amd64 --tar`, or cross-build from Windows with `scripts/build.ps1 -Target linux-amd64 -Tar`.
- The package contains `chronicles-server`, `chronicles-dbtool`, `defaults/`, `webui/`, `companion/`, and `packaging/` (systemd unit + install/uninstall).
- Admins can create/list/download backups and stage a restore in Settings -> Backup; snapshots live under `<data>/backups` and a staged restore is applied on the next server start.
- `sudo bash packaging/install.sh` installs to `/opt/chronicles-decree` with data in `/var/lib/chronicles-decree` and enables `chronicles-decree.service`.
- First-run setup is loopback-only: use `ssh -L 8080:127.0.0.1:8080` or a local browser. Configuration is via `/etc/chronicles-decree.env` (`CHRONICLES_DATA`, `CHRONICLES_LISTEN`, ...).
- Packaging procedure: `scripts/build.ps1` / `scripts/build.sh`; runtime layout in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## System Topology & Storage Engine
- Backend Philosophy: Lightweight Go binary using native net/http and http.ServeMux with standard library plugin mechanisms for LLM providers (e.g., OpenAI). Communication over REST for control states and Server-Sent Events (SSE) for non-blocking stream delivery.
- Definitions: Universe/character/promptbook/lorebook rows live in `profile.db`; `defaults/` is the read-only shipped catalog imported explicitly. Files remain for generated images/media and explicit import/export.
- Shipped defaults (`defaults/`): `defines/` holds the base prompt inserts (party/universe generation, image textgen, grouping delimiters, message wrap); `configs/` holds active settings (`app.json`, `scroll.json`). Loader merges both into one document; universe/character/chat text appends to those bases.
- Isolated Database Isolation (SQLite with WAL mode): Lazy Closing SQLITE
	- Every handle uses WAL, `foreign_keys=ON`, a configurable busy timeout/cache/temp store/mmap (`app.sqlite`), and checkpoints with `wal_checkpoint(TRUNCATE)` on idle close; multi-step writes use `BEGIN IMMEDIATE` while reads stay deferred. Inactive profiles close after `app.spaces.idle_minutes` (default 30, 0 disables).
	- App_Core.db (system): accounts, sessions, system config.
	- `users/<id>/profile.db` (profile): profile, API connections/secrets, promptbook, characters, user lorebooks.
	- Lore Books: per-profile named rule maps with keyword, BM25, turn-count, recursion, and probability conditions. One library surface: `GET /lorebooks` (`return=books|entries|complete`), `/lorebook` (whole book), `/lorebook/entry` (single entry).
	- `users/<id>/Chat_[ID].db`: chat settings + history with Original/Compression/Summary fields + chat lorebook + party tables + current context window state
- Abstract API Connection using Reference ID


Deployment (Linux)

    Static Go binary (CGO_ENABLED=0); the target needs no compiler, Node, or SQLite libraries at runtime.
    Build natively with scripts/build.sh --target linux-amd64 --tar, or cross-build from Windows with scripts/build.ps1 -Target linux-amd64 -Tar.
    The package contains chronicles-server, chronicles-dbtool, defaults/, webui/, companion/, and packaging/ (systemd unit + install/uninstall).
    Admins can create/list/download backups and stage a restore in Settings → Backup; snapshots live under <data>/backups and a staged restore is applied on the next server start.
    sudo bash packaging/install.sh installs to /opt/chronicles-decree with data in /var/lib/chronicles-decree and enables chronicles-decree.service.
    First-run setup is loopback-only: use ssh -L 8080:127.0.0.1:8080 or a local browser. Configuration is via /etc/chronicles-decree.env (CHRONICLES_DATA, CHRONICLES_LISTEN, ...).
	
	
Versioning

    The build is pre-1.0 while the system is undeployed: main.buildVersion is stamped from git describe --tags --always --dirty (or --version), and the packaged VERSION/-version must match the tag.
    Schema tiers (system/profile/chat) version independently and use append-only migrations. Bundle formats carry their own format/version; entity created_by/version is content revision, not the app version.
    Compatibility starts at 1.0: pre-1.0 dev schemas may be rebuilt, but the version still bumps so stale data fails loudly. At 1.0, migrations, previous-format imports, and operator backup/restore are release gates. HTTP routes stay unversioned until an external API client exists.
    Policy and the bump checklist: docs/versioning.md.


Sharing & Branching

    Two sharing layers: JSON bundles (primary, one file per entity, no assets: /export + /import) and optional tar.zst folder archives (/export/bundle + /import/bundle) for external sharing.
    Universe archive = primary universe card (<name>.json or legacy universe.json) + prebuilt characters/ + assets/ images (+ reserved lorebooks/); character archive = primary character.json + reserved images/.
    Default archive names are prefixed by kind (universe_<Name>.tar.zst, character_<Name>.tar.zst); bulk exports use _all.
    Import modes are skip, overwrite, and copy; copy allocates the next identity slot (7L7_Mira -> 7L70_Mira), never a display suffix. Bundles never include secrets.
    Chat sharing is bundle-dependent and deferred. Chats are duplicated internally by branching: POST /chats/{id}/branch {turn_id, name} copies the story through a turn (settings, turns, party, chat lorebook, starred references, images) into a new named chat.


Identity & Naming

    Universes and characters created through the app carry a UTC date-code prefix: base36((YY*366)+dayOfYear), 3 chars, plus an optional duplicate slot from [0-9@A-Z], then _display (7L7_Mira, 7L70_Mira). The prefix is the storage identity (uniqueness, database row key, references, exports); every UI label and prompt renders the display name.
    Manual creation of a duplicate name is a conflict (the reminder); creation never auto-allocates a slot. Imports normalize a missing prefix to the import day, then: identical content -> duplicate (no write), same creator + higher dotted-numeric version -> updated in place, otherwise skip|overwrite|copy; copy allocates the next slot and exhaustion is a 409.
    Import reports add duplicates and updated alongside added|renamed|overwritten|skipped.


Starred Lore Entries (Todo?)

    A per-chat shortlist of references to ordinary lorebook entries (chat, universe, or attached user book); the entry keeps its own trigger/placement/budget settings.
    chat_favorite rows (scope, book, name, position) live in the chat DB; the list caps at 24 and unlisted order is stable.
    Starred overlay from the prompt-bar button (or ?window=chat-starred), plus star/unstar in the chat lorebook editor. + new note creates a chat entry with transient + ignore-budget + every-turn + priority 10000 defaults.
    Static entries are tinted and confirmed before starring (edits append an update directive every turn); transient entries reinsert their current text.
    Deleting/renaming the owning entry leaves a dangling reference shown as missing, which can only be unstarred. API: GET/POST /chats/{id}/favorites, POST .../reorder, DELETE .../{id}.

