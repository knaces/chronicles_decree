# Chronicles Decree
A narrative scenario chat system designed for more effective and efficient long form content. Server backend and webui frontend for single or multiusers.

> **Scope:** conceptual, forward-facing overview. It describes intent and broad
> architecture and is allowed to lag. Current behavior lives in
> [ARCHITECTURE.md](ARCHITECTURE.md) and [docs/subsystems/](docs/subsystems/);
> machine facts in [docs/generated/](docs/generated/).

## Focus
- Flexible: Universe (Defined environment scenario) focussed over character. This provides greater foundaiton flexibility while maintaining the ability to chat with individual characters or groups.
- Effectiveness: Reduce need for larger context windows whiling maintaining the largest percentage of cache hits through a carefully structured payload design combined with the subsystems appending "ScrollCache", Compression (middle history), and COT Summary (old history) engine.
- Asynchronous requests with multiple connection types support (main chat called universe, party members, and even image generation can all be on defined seperate connections)

## Notes:
- 8K max context window minimum. Best with model context at least 16k or higher. Personal recommendation of operating around 32k to 48k max context windows.
- Design is focussed around a central chat. Party members are directly supported as second class in terms of flow. (May consider changes to offer real group equal class chat but not the primary focus of this application)

## Important Note: 2026-11-23
This software is in a usable but early development stage. There still may have some rough edges here and there until it is polished.

## Documentation
- [docs/subsystems/README.md](docs/subsystems/README.md) — subsystem and curated-guide index.
- [docs/agent-reference.md](docs/agent-reference.md) — repo map, commands, and change guide.
- [docs/auth.md](docs/auth.md) — accounts, sessions, profile spaces, LAN setup.
- [docs/sharing.md](docs/sharing.md) — export/import bundles and the shared folder.
- [docs/systems.md](docs/systems.md) — conceptual subsystems and flows.
- [docs/database.md](docs/database.md) — SQLite tiers, migrations, and table ownership.
- [docs/versioning.md](docs/versioning.md) — build/schema/bundle version rules and the 1.0 compatibility gate.
- [docs/routing.md](docs/routing.md) — HTTP and frontend routing.
- [docs/testing.md](docs/testing.md) — test layers and commands.
- Generated facts live under [docs/generated/](docs/generated/); regenerate with `scripts/docs`.

#License
This software is currently licensed under the PolyForm Noncommercial License 1.0.0 for our code. Incorporated third party components are licensed under their original license including (react-mosiac and BlueprintJS under the Apache License 2.0)

## FAQ
+  Why make your own software? Silly Tavern is flexible and there are other alternaives that I can look at.
	- Too many little things add together that just make me want to create my own. Most importantly, I think efficient use of token is critical for a RP experience since it reduces both cost, delay for reponses since there less to proccess, and improve the performance due to allowed general context window.
	- I basically dislike Silly Tavern approach. Lack of proper design around Prompt Prefix Caching where chunking is a poor experience and doesn't account for lorebooks. Image blocking serial generation also make image support too annoying to use.
+ What are the remote connections and security considerations?
	- Basic security exist but remote connections is espected through tunneling systems like tailscale or netbird.
+ What about privacy?
	- Nothing is sent externally. The sofware itself does of course locally keep data centrally on your server.

## Design
```
Design: Server backend with WebUI frontend

Server: Primary server and static host.
- Language: Go
- Primary Frameworks: SQLite3 (WAL Mode)

Companion Server: Used for llmlingua-2 backend server compression
- Language: Python
- Primary Frameworks: LLMLingua-2

Interface: Browser Based
- Language: Html / Javascript
- Primary Frameworks: Vite, Lit, @huggingface/transformers (ONNX checkpoints)
```

General Flow Design
```mermaid
flowchart LR
	subgraph current_turn_payload
		direction TB
		triggered_new_lore -->
		new_turn_verbatim_text
	end

	subgraph paylod_structure
		direction TB
		subgraph static
			direction TB
			universe_prompt_instructions --> 
			user_injected_instructions --> 
			universe_scenario --> 
			baked_lore
		end
		static --> scrollcache
		subgraph scrollcache [Scroll Context Window]
			direction TB
			subgraph prepend_rollover
				direction TB
				cot_summaries -->
				compressed_turns -->
				verbatim_turns_minusrecent4
			end
			prepend_rollover --> append_placeholder
		end
		scrollcache --Rebuilt Every Turn--> transient

		subgraph transient [Transient Data]
			direction TB
			probability_rolls -->
			transient_references
		end
		transient --Rebuilt Every Turn--> sacrifice

		subgraph sacrifice [Volatile Data]
			direction TB
			user_volatile_data -->
			last_four_verbatim_turns -->
			post_instructions
		end
	end

	subgraph gen_triggers
		direction TB
		new_session
		static_lore_change
		proccessed_turns_over16
	end

	%% Flow
		gen_triggers e1@--> |Generate new payload| paylod_structure
		paylod_structure e2@--> |new user/universe turns| current_turn_payload
		current_turn_payload e3@-.-> |Turn < 16 append| append_placeholder
		current_turn_payload e4@-.-> |Turn ≥ 16 Reset| gen_triggers
		e1@{ step: 1 }
		e2@{ step: 2 }
		e3@{ step: 3 }
		e4@{ step: 4 }
```

## Future Considerations:
- Inventory System
- Goals tracking system
- Scene Tracker System: For efficient timeline and memory retrieval using a llm for full summarization system. Adding context force toggled and priority system for greater historical data groupped by context.
- Volatile history pull: BM25 and vector search in parallel and merged with Reciprocal Rank Fusion | Lossy chunking with Semantic Memory Layering. Reutilize lore fuzzy and score matching - Manual toggle to include/disable matching. Manual Pinning system.
- Websearch pulling
- TTS support
- ASR support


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

## Scopes
- Application level - `defaults/configs` (bootstrap + settings) and `defaults/defines` (base prompts), where global settings exist
- User Level - Where most defaults exist. User Lorebooks
- Static Level - Mostly template or static data. Universe and character templates. Promptbook shared instructions. Universe Lorebooks
- Promptbook entries are profile/chat-referenced supplements with a `placement` (`instruction` static or `post` volatile tail) and, for post entries, a multi-select `scope` (`user`/`party`/`universe`; all three default). Post entries are filtered per generation surface and never enter the cached piggyback prefix.
- Chat Level - Overrids on inherited data. Chat specific Lorebook and party appends

## Token System
- Abstract token counter chosen per API connection: real BPE for `cl100k_base` / `o200k_base` model families; unknown encodings fall back to rune counting (SentencePiece/Llama3 BPE are planned, not implemented)

## Configured and Adaptive Concurrent pool request system with queue
- Per API master limit and Per defined connection limit, and a hard limit of one per user/universe/party member
- Automated reactive throttle system with a pool per unique combination ( baseurl, accountname, model, provider, requesttype ) - automatically scales back to accepted concurrent limits with a slow incremental recovery test system

## ScrollCache
Authoritative description: [docs/scrollcache.md](docs/scrollcache.md). Summary:
- One MCW per chat (`context.settings.max_tokens` -> connection `context_size` -> 48000); the emitted payload never exceeds it.
- Hard blocks are subtracted first (INSTRUCT -> CT -> MRT -> LB) and `AT = max(0, MCW - hard)` splits into R (append headroom), V (verbatim), C (compressed), S (summary residual) from `user.scroll.budget` (Simple / Traditional / Advanced).
- Lore is soft. When the hard blocks do not fit, non-`ignore_budget` lore is trimmed first, then up to half the recent rounds; only INSTRUCT+CT or untrimmable ignore-budget lore hard-fail. `AT = 0` warns (every turn rebuilds). `allow_lore_overage` relaxes the lore budget, never MCW.
- Rebuild only on: unbuilt/dirty, a >5 min activity gap, `turnsSinceRebuild >= RBT`, or `total_tokens + pending > MCW` (the new user message included). Otherwise the pull is an append: the static prefix stays fixed, new turns and triggered lore are added within the append budget, and a deferred reference is simply skipped - it never forces a rebuild.
- Payload order is cache-critical and fixed: static (card instructions -> card example -> promptbook -> scenario -> chat defines -> party cast -> baked references) -> scroll (summary head -> compressed middle -> verbatim base -> living appends) -> transient (transient/probability references) -> volatile (action writer -> newest turns -> post instructions -> final instruction). One ordered contributor list owns it.
- Per-entry triggers: cadence -> keyword -> score (pass 0 only) -> probability (at most one roll per pull; already-transient entries roll first). Recursion is keyword-only, and each pass scans text activated by earlier passes.
- Cache identity = base URL + secret account + model. `prompt_cache_key` derives from the prefix; `previous_response_id` is reused only while its recorded prefix hash matches, and is dropped on TTL expiry. Specialized reactions and image textgen use no provider ids.

## Dual-Engine Narrative Truncation & Compression Pipeline
- The Async Mid-Tier Cleaner (LLMLingua-2)
	- Continuously background worker processing turns using LLMLingua-2 and saved into DB. Graceful Fallback on Compression to raw content if rebuild happens before compression finish
	- Compression Settings:
		- Compression rate default 0.65  //should be configurable since .55 to .7 are all sorta valid options
		- force_tokens: for \n, ", ', `, *, :, and active character names //maybe others? probably should be configurable
		- Two Methods: 
			- Background Clientside Processing: Primary Method unless disabled. 
			- @huggingface/transformers (ONNX) - https://huggingface.co/docs/transformers.js
			- microsoft/llmlingua-2-xlm-roberta-large-meetingbank - https://huggingface.co/microsoft/llmlingua-2-xlm-roberta-large-meetingbank  //note 512-token context limit
			- Server Background Processing: Backup Method. LLMLingua-2 using Hugot using ONNX Runtime in separate background process. Low priority phase
			-  danielfcramos/llmlingua-2_onnx-output-quantized - https://huggingface.co/danielfcramos/llmlingua-2-onnx-quantized  //note 512-token context limit
		- The Operational Reality: When the rebuild_payload() checkpoint fires, after Verbatim is allocated, compressed turns are then filled in until the max is reached before using preplan summaries
- The Front-Loaded System Anchor (<preplan>)
	- Executed directly by the primary LLM at generation start. This acts as a Chain-of-Thought steering mechanism to lock character consistency and track statistics without data drift. The seeded `preplan_summary` from-provider rule strips the block from the visible text and writes its capture to the reply summary (`/lastreply field=summary text=$1`).
	- The Operational Reality: After everything filled (Verbatim and Compressed), summaries are used to fill in old history
		- Brief 50-100 token target
		```text
			Chain-of-Thought
			Before generating any response, you MUST open a <preplan> block and update the scene state using strict, high-density telegraphic shorthand. Do not use full sentences, filler words, or conversational prose. 
		
			Use this exact format:
			<preplan>
			LOC: Location | ACTORS: Name, Name | CHANGES: +Item, -Item | CLOCK: Timer
			</preplan>
		
			CRITICAL: The <preplan> block must be under 30 words total. Proceed to the main response only after closing the tag. Use telegraphic shorthand (fragments, dropped articles, abbreviated recurring names, Unicode/ASCII symbols) unless ambiguity risk exists.
		```

## Universe cards
- Cards live in `profile.db` (`universe` rows hold the card JSON without characters; `universe_character` rows hold the universe-local cast). Gallery images live under `<data>/media/universe/<id>/<batch>/` and are indexed in the profile `media` table (same index for character avatars).
- `defaults/universe/<Name>/` (`<Name>.json` preferred; legacy `universe.json` also reads) is the shipped, read-only catalog. It is imported explicitly (starter/reload picker, bundle import) into the profile; nothing is scanned into a profile on open.
- Instruction and post-instruction sets carry `default_toggle` (per-chat starting state) and `required` (always on; per-chat toggles cannot disable it, enforced server-side). Scenarios are single-select and carry instruction/post text, `image_style`, and greeting messages.
- Prompt text may use `<<< ... >>>` instead of a quoted JSON string; quotes, backslashes, and newlines need no escaping.
- Cards carry no promptbook references: supplements live in the profile promptbook, and regex rules live in `user.config.regex` (profile) or a universe card's `regex` field. Rules are split into `to_provider` (request patching; targets + block groups + newest-first `older_than`) and `from_provider` (saved response transforms; optional boundaries + `capture_once`); per-chat `regex.disabled` overrides ids.
- Profile reset (`POST /profile/reset`, Settings → Profile) clears chats, universes, characters, promptbook, lorebooks, quick replies, prompt overrides, and images, then re-seeds shipped prompts; API connections, secrets, and the account stay unless `clear_connections` is set.

## Unified Lorebook Architecture 
- Matches traditional World Info systems but uses a named rule map with per-entry condition scopes and a late transient block.
- Entry shape (defaults/universe/template.json is canonical):
	- Keyed by rule name. `description` is required; every other field defaults (a missing `keyword` block is an empty list, so an entry with no other condition is always-on).
	- `enabled` (default true), `transient`, `priority` (default 1000), `ignore_budget`
	- `scope { chat, instructions, active_party, lorebooks, recursion_max, recursion_only }`
	- `turn_type` (user | universe | any; default user)
	- `match_turns` (default 4), `match_token_window` (default 2000)
	- `on_turn_count` (every N turns; 0 disables)
	- `keyword { list, fuzzy }`, `score_match { k, b, tk }` (BM25), `probability` (0-100)
- Homes (one manager, one API):
	- G1 Chat: Chat_[ID].db `lorebook` table (name-keyed JSON spec rows)
	- G2 Universe: the `lorebook` map inside the universe card row, one automatic book per universe name
	- G4 User: profile.db `lorebook_book` metadata + `lorebook` entries; multiple named user books, private to the profile
	- G3 Global is reserved; `/lorebooks` itself is the aggregate view across user, universe, and chat.
- API shape (three routes, one job each):
	- `scope` is `user` (lorebook = user book name), `universe` (lorebook = universe name), or `chat` (chat = numeric chat id).
	- `GET /lorebooks` lists books. `return=books` (default) gives summaries, `return=entries` adds entry names, `return=complete` adds full entry specs. Filters: `scope`, `lorebook`, `q`, and `chat=<id>` (only books attached to that chat). These are bulk pulls; single-entry arguments are rejected here.
	- `/lorebook?scope=&lorebook=` manages one whole book: GET returns the entry map, POST creates (409 if it exists), PUT replaces, DELETE removes. For chat, pass `chat=<id>` (or `lorebook=<id>`).
	- `/lorebook/entry?scope=&lorebook=&entry=` manages one entry: GET/POST/PUT/DELETE with the entry name required.
- Chat attachment: the chat book and its universe book are automatic; named user books are attached through `lorebook_refs` on the chat and are the only user books that resolve into that chat's prompt.
- Condition model: `enabled` is the only absolute gate. After it, the trigger methods are OR'd in priority order — turn-count cadence -> keyword (exact+fuzzy) -> score (BM25, pass 0 only) -> probability (at most one roll per pull) — and the first satisfied method triggers. An entry with none of those configured is always-on (the deliberate default; `on_turn_count: 1` is the explicit spelling). Scope text, match window (`match_turns`/`match_token_window`), and turn type bound what a method scans; recursion is keyword-only (each pass scans text activated by earlier passes), score matching is pass-0 only, and a matched entry is never re-tested.
- Placement:
	- Static references bake into the consolidated `# References` block on rebuild.
	- New or updated references triggered between rebuilds append to the Scroll Block.
	- `transient: true` references and probability-triggered references land in the late transient block, ordered by priority, so they do not disturb the cached prefix. A probability roll happens at most once per entry per pull; an already-transient entry rolls first and skips keyword/score work when it fires.
- Trigger Types:
	- Always On (no conditions configured, or `on_turn_count: 1`) - Baked / Rolling Append
	- Match based - Baked / Rolling Append
		- Keyword match system
			- Matching:
				exact
				fuzzy
					- <5 characters: exact match
					- 5+ single words: Levenshtein distance with .85 match
					- Multi-Word Phrase: Token Set Ratio using a sliding window
		- Preliminary vector matching and BM25 matching (k/b/tk)
	- Probability Based - Transient Block only
- Recursion: `scope.lorebooks` scans matched references; `recursion_max` bounds levels and `recursion_only` requires a minimum level. A cycle guard stops re-matching an entry.
- Multiple Scopes:
	- Universe Level: From the initial universe static defines, one automatic lorebook under the universe name (G2)
	- User Level: Multiple named user lorebooks, self created or imported from other users (G4)
	- Chat Level: A chat-specific book (G1), plus the universe book and any attached user books. Only attached user books are visible/resolved for the chat.
	- `/lorebooks` is the global aggregate view; G3 is reserved for a future global book.
- Lorebook format
	- Grouped reference
	```text
		# References
		## G1
		### R1
		{data}
	
		### R2
		{date}
	
		## G3
		### R23
	```
	- References shothand (1-2 Reference)
	```text
		[G1,R1]
		{data}
	
		[G4,R3]
		{data}
	```

## LLM Party
- Natively supported. Party membership is **per chat** (member 0 = User); universe cards supply predefined character cards for import.
- Source: Can exist in universe templates for import, self created, and imported from other users
- Instruction scopes (append-only, never replacement):
	- Shipped prompts (`defaults/defines/instructions.json`) `user.party_generation` / `user.universe_generation`: the base single/group and sticky single/group prompts, wrappers, pacing, and post instructions
	- Profile (`user.config.party` / `user.config.party_generation` / `user.config.universe_generation`): additional appends and connection defaults
	- Chat/party overrides: additional appends
	Universe and character cards never contribute party prompt text. Resolution order is base -> profile -> chat. Each layer appends its non-empty text; the base formatting rules are never removed.
	- `party_generation.single`/`group` are the top instruction; `single_sticky`/`group_sticky` replace them in sticky mode. `post_instruct` follows; piggyback calls append `post_instruct_piggyback` instead so the `<turn>` format is reinforced after the cached prefix.
- Party generation and universe generation are separate pipelines. Authoritative block order, cache identity, and the universe `user`/`grouped`/`individual` modes live in `docs/plans/party-generation.md` and `docs/plans/scrollcache-identity.md`.
- Party generation piggybacks the universe payload when the call runs on the universe connection identity (base URL + secret account + model) and `party_specialized.enabled` is false: `party_generation.single|group` (or the sticky variant) -> `[party_personality]`+`[party_example]` -> triggered lore -> cached scroll minus the last four continuous turns -> `post_instruct_piggyback`. A different connection uses the short format automatically (party instructions -> triggered lore -> history bounded by the connection's `context_size` (MCW), or its `party_specialized` window -> `post_instruct`) with its own identity cache. Enabling `party_specialized` on the universe connection is the deliberate cache-breaking choice.
- Universe response to party:
	- The default reuses the universe connection's scroll cache; a different universe party-response connection (or `party_specialized.enabled`) selects the short universe-party payload bounded by that connection's window.
	- `universe_generation.party.header/footer` wrap the party message(s); `party.pacing` + `party.post_instruct` follow.
	- `universe_generation.party.final_instruct` is always appended for party reactions; `universe_generation.user.final_instruct` is used for user replies.
	- `universe_response=user` has no separate reaction call: party turns sit before the user turn, `party.post_instruct` is prepended to the user post instructions, and pacing is not inserted.
- Character `personality`/`example` and universe `example`/`party_example` are the party-specific blocks; `description`/`notes`/`entries` remain G5 lore.
- The optional universe party-response connection is a profile-database override (profile default + per-universe `universe_override` row), never a universe card or a shipped-defaults value.
- Response formats:
	- Single and grouped calls both use `<turn character="Name">...</turn>` blocks. A single call writes one block for the selected member; a grouped call writes one block per character.
	- An empty `<turn>` block means silent (no turn). `OFFSTAGE` inside a block marks that member offstage in sticky mode; normal mode ignores the state. A free-text individual reply without a block is accepted as compatibility.
- Flexible
	- Party Response Generation: Individual (concurrent or turn based) or a single consolidated grouped party generation request
		- Generation Triggers (who needs to speak):
			- Trigger modes: `normal` keeps the concurrent triggers independent; `sticky` makes `state.present` a scene variable (keyword/toggle matches bring a member onstage, turn-counter/probability fire only while onstage, and the user or an OFFSTAGE reply takes them offstage).
			- Turn Counter: 0 = disabled, 1 = Always, 2+ = multiple turns | option for what constitute a turn (universe only, full round rotation, any turn)
			- Probability based
			- Single Turn triggers: keyword name/nickname based
			- Toggled Triggers: keyword name/nickname based toggles the on or manual toggle on | disabled by manual toggle off or special LLM instruction of OFFSTAGE
		- consolidated group request system
			- Designed to consolidate and parse group responses in a specific less cognitive attention friction method possible (xml turn tags)
			```text
				<turn character="Name">
				-Physical actions or expressions* "Spoken dialogue."
				</turn>
				<turn character="Second Name">
				-Physical actions* "Spoken dialogue."
				</turn>
			```
	- Universe Response Generation: Individual or a single consolidated universe group response or prepended alongside user prompt.
- Aspect Payload
	1. Universe normal reply to the scene (user, or user + injected party group) - user payload
	2. Party replies to the scene - party payload (history-only; no static instructions)
	3. Optional universe response to party (individual or consolidated) - reaction payload
	4. User prompt as a normal message; deferred party replies injected near it (transient, uncached) - user payload
- Conceptual Party Flow
	```mermaid
	flowchart BT
		UMR[Universe Main Reply] --with party--> party_members
		UMR[Universe Main Reply] --just user--> user
		
		subgraph party_members
			llm_generated_replies --> IGR@{ shape: documents, label: "Individual Party LLM Gen Replies"}
			llm_generated_replies --> GGR[Consolidated group]
	
			IGR & GGR --> party_pending_replies
		end
	
		party_pending_replies --Universe Individual Response--> UPR[Universe Reply per individual]
		party_pending_replies --Universe Group Response--> UPRG[Universe Reply to consolidated replies]
	
		UPR & UPRG & party_pending_replies --If not injected,<br>held until commited--> pending_chat_history
	
		user o--Trigger Commit--> pending_chat_history --> chat_history
	
		party_pending_replies --If no universe direct replies, Injected with User<br>Universe responds to everyone--> user --Commit previous Universe main replies and current user message--> chat_history
		user --new main reply generated--> UMR
	```
- Todo: Expand capabilities for more flexibility in use. Building a chatroom style, freeform style that exist on same level as universe including disable universe generation, and possibly others that can reasonable fit within original design structure.

## Providers and model metadata
- Two layers, no duplicated settings: an **API** is the provider account (protocol, base URL/endpoint, auth, headers, absolute concurrency) and has no type or model; a **connection** is one usable configuration on it (type, model, tokenizer, generation/image settings, extra headers, concurrency) and has no protocol/base URL/auth. One API can back any number of connections, including a chat connection and an image connection at once; the type only has to be supported by the protocol.
- Provider presets: OpenAI-compatible, KoboldCpp native, OpenRouter (`https://openrouter.ai/api/v1`), and NanoGPT (`https://api.nano-gpt.com`; `/api/v1/chat/completions`, `/api/v1/models?detailed=true`, `/api/v1/images/generations`, and image models at `/api/v1/image-models`). Provider specs supply default base URL and chat/model/image paths, plus per-connection-type model catalogs; per-connection `params` still override them. Model lists are filtered by the connection type when the provider reports capabilities.
- Model lists are enriched from a cached LiteLLM `model_prices_and_context_window.json` snapshot under `<data>/cache/`, refreshed every 24 hours with the previous copy as the offline fallback. It adds context/output limits, pricing, mode, and vision/reasoning flags.
- The connection editor shows the selected model's details and uses the model's max input/output as the context and max-response caps (with a "use model max" action). NanoGPT has no LiteLLM rows yet, so its own model list remains the fallback.

## Image generation
- Prompt commands: `/image <prompt>` (direct text→image), `/img <focus|text>` (the text model writes the description; focus `free|blank|env|user|npc|active`, any other text is the focus instruction, bare `/img` = `/img free`), `/party` (out-of-turn party reactions), and `/db get|set ...` (read/write committed reply summaries). The prompt-bar **Commands & macros…** popup lists commands and macros (`{{user}}`, `{{universe}}`, `{{party}}`, `{{allparty}}`, `{{allnotuser}}`, `{{self}}`, `{{image_model}}`, plus the command-only `{{selfid}}`/`{{targetid}}`).
- Two-step prompts carry one subject-neutral focus slot, `Image focus: <reference or text>`, between `textgen_pre` and `textgen_post`. Focus reference strings live on the image target connection (`image_focus_instructions`) with shipped defaults and per-key override; `blank` injects no slot.
- Reply metadata: `/db` targets committed rows by `turn=` or an explicit `back=` (position order) with `owner`/`target`/`role`/`origin` filters; `/lastreply` targets the current group's pending draft first, then committed. The optional `<db>` block (chat toggle `actions.db`, off by default) lets the model run the same commands; its instruction lives in `defaults/defines/instructions.json user.db`.
- Debug → Images is a small image lab for running direct and two-step requests and inspecting the queued job/image status.
- Multimodal support (context to image) and two-stage support (context to image generation text -> image generation)
- NonBlocking Concurrent generation (still limited by Configured and Adaptive Concurrent request System)
- Style bias is scenario-scoped: a universe card's active scenario carries `image_style`; switching scenarios switches the bias.
- Settings precedence: built-in defaults -> `user.config.image` -> active scenario `image_style` -> image target connection -> chat override.

## Starred Lore Entries
- A per-chat shortlist of references to ordinary lorebook entries (chat, universe, or attached user book); the entry keeps its own trigger/placement/budget settings.
- `chat_favorite` rows (`scope`, `book`, `name`, `position`) live in the chat DB; the list caps at 24 and unlisted order is stable.
- **Starred** overlay from the prompt-bar button (or `?window=chat-starred`), plus star/unstar in the chat lorebook editor. **+ new note** creates a chat entry with transient + ignore-budget + every-turn + priority 10000 defaults.
- Static entries are tinted and confirmed before starring (edits append an update directive every turn); transient entries reinsert their current text.
- Deleting/renaming the owning entry leaves a dangling reference shown as missing, which can only be unstarred. API: `GET/POST /chats/{id}/favorites`, `POST .../reorder`, `DELETE .../{id}`.

## Identity & Naming
- Universes and characters created through the app carry a UTC date-code prefix: `base36((YY*366)+dayOfYear)`, 3 chars, plus an optional duplicate slot from `[0-9@A-Z]`, then `_display` (`7L7_Mira`, `7L70_Mira`). The prefix is the storage identity (uniqueness, database row key, references, exports); every UI label and prompt renders the display name.
- Manual creation of a duplicate name is a conflict (the reminder); creation never auto-allocates a slot. Imports normalize a missing prefix to the import day, then: identical content -> `duplicate` (no write), same creator + higher dotted-numeric version -> `updated` in place, otherwise `skip|overwrite|copy`; copy allocates the next slot and exhaustion is a 409.
- Import reports add `duplicates` and `updated` alongside `added|renamed|overwritten|skipped`.

## Sharing & Branching
- Two sharing layers: JSON bundles (primary, one file per entity, no assets: `/export` + `/import`) and optional `tar.zst` folder archives (`/export/bundle` + `/import/bundle`) for external sharing.
- Universe archive = primary universe card (`<name>.json` or legacy `universe.json`) + prebuilt `characters/` + `assets/` images (+ reserved `lorebooks/`); character archive = primary `character.json` + reserved `images/`.
- Default archive names are prefixed by kind (`universe_<Name>.tar.zst`, `character_<Name>.tar.zst`); bulk exports use `_all`.
- Import modes are `skip`, `overwrite`, and `copy`; copy allocates the next identity slot (`7L7_Mira` -> `7L70_Mira`), never a display suffix. Bundles never include secrets.
- Chat sharing is bundle-dependent and deferred. Chats are duplicated internally by branching: `POST /chats/{id}/branch {turn_id, name}` copies the story through a turn (settings, turns, party, chat lorebook, starred references, images) into a new named chat.

## Versioning
- The build is pre-1.0 while the system is undeployed: `main.buildVersion` is stamped from `git describe --tags --always --dirty` (or `--version`), and the packaged `VERSION`/`-version` must match the tag.
- Schema tiers (system/profile/chat) version independently and use append-only migrations. Bundle formats carry their own `format`/`version`; entity `created_by`/`version` is content revision, not the app version.
- Compatibility starts at 1.0: pre-1.0 dev schemas may be rebuilt, but the version still bumps so stale data fails loudly. At 1.0, migrations, previous-format imports, and operator backup/restore are release gates. HTTP routes stay unversioned until an external API client exists.
- Policy and the bump checklist: [docs/versioning.md](docs/versioning.md).

## Deployment (Linux)
- Static Go binary (`CGO_ENABLED=0`); the target needs no compiler, Node, or SQLite libraries at runtime.
- Build natively with `scripts/build.sh --target linux-amd64 --tar`, or cross-build from Windows with `scripts/build.ps1 -Target linux-amd64 -Tar`.
- The package contains `chronicles-server`, `chronicles-dbtool`, `defaults/`, `webui/`, `companion/`, and `packaging/` (systemd unit + install/uninstall).
- Admins can create/list/download backups and stage a restore in Settings → Backup; snapshots live under `<data>/backups` and a staged restore is applied on the next server start.
- `sudo bash packaging/install.sh` installs to `/opt/chronicles-decree` with data in `/var/lib/chronicles-decree` and enables `chronicles-decree.service`.
- First-run setup is loopback-only: use `ssh -L 8080:127.0.0.1:8080` or a local browser. Configuration is via `/etc/chronicles-decree.env` (`CHRONICLES_DATA`, `CHRONICLES_LISTEN`, ...).
- See [docs/deploy.md](docs/deploy.md) for upgrade, backup/restore, firewall, and troubleshooting.
