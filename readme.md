# Chronicles Decree
A narrative scenario chat system designed for more effective and efficient long form content. Server backend and webui frontend.

## Focus
- Flexible: Universe (Defined environment scenario) focussed over character. This provides greater foundaiton flexibility while maintaining the ability to chat with individual characters or groups.
- Effectiveness: Reduce need for larger context windows whiling maintaining the largest percentage of cache hits through a carefully structured payload design combined with the subsystems "ScrollCache", Compression, and COT Summary engine.

## Important Note: 2026-11-12
This software is currently in the extemely early stages of development. 

## Documentation
- [docs/README.md](docs/README.md) — index of curated and generated docs.
- [docs/agent-reference.md](docs/agent-reference.md) — repo map, commands, and change guide.
- [docs/auth.md](docs/auth.md) — accounts, sessions, profile spaces, LAN setup.
- [docs/sharing.md](docs/sharing.md) — export/import bundles and the shared folder.
- [docs/systems.md](docs/systems.md) — conceptual subsystems and flows.
- [docs/database.md](docs/database.md) — SQLite tiers, migrations, and table ownership.
- [docs/routing.md](docs/routing.md) — HTTP and frontend routing.
- [docs/testing.md](docs/testing.md) — test layers and commands.
- Generated facts live under [docs/generated/](docs/generated/); regenerate with `scripts/docs`.
- Historical architectural spec: [docs/archive/architectural-spec.txt](docs/archive/architectural-spec.txt) (retired, not authoritative).

#License
This software is currently licensed under the PolyForm Noncommercial License 1.0.0 for our code. Incorporated third party components are licensed under their original license including (react-mosiac and BlueprintJS under the Apache License 2.0)

## FAQ
+  Why make your own software? Silly Tavern is flexible and there are other alternaives that I can look at.
	- Too many little things add together that just make me want to create my own. Most importantly, I think efficient use of token is critical for a RP experience since it reduces both cost, delay for reponses since there less to proccess, and improve the performance due to allowed general context window.
	- I basically dislike Silly Tavern approach. Lack of proper design around Prompt Prefix Caching where chunking is a poor experience and doesn't account for lorebooks. Image blocking serial generation also make image support too annoying to use.
+ What are the remote connections and security considerations?
	- Basic security exist but remote connections is espected through tunneling systems like tailscale or netbird.
+ What about local llm support
  	- It's planned but lower priotiy. Cloud llm just have too large an advantage while local maybe be better for supplementing.
+ What about privacy?
	- Nothing is sent externally. The sofware itself does of course locally keep data centrally on your server.
+ Why the non-commercial license
	- It's been proven that commercial entities rarely contribute back to the open source community while benefiting from it, especailly smaller projects so I rather create a clear limit.
+ Am I open to feedback and code mergers?
	- Yes, I welcome the community to assist in development if they believe in my design. Please just be aware that it will be commited under the stated noncommercial open source license and you will giving me permission for additonal commercial sublicense in the future. While I don't think any commercial endevors will likely come from this, please leave a method of contact information in case it does for compensation.

## Design
```
Language: GO
Frameworks: Vite, Lit, llmlingua-2 (server and browser version), SQLite3 (WAL Mode)
Design: Server backend with WebUI frontend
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
- Dice Roll System
- Inventory System
- Goals tracking system
- Scene Tracker System: For efficient timeline and memory retrieval using a llm for full summarization system. Adding context force toggled and priority system for greater historical data groupped by context.
- Volatile history pull: BM25 and vector search in parallel and merged with Reciprocal Rank Fusion | Lossy chunking with Semantic Memory Layering. Reutilize lore fuzzy and score matching - Manual toggle to include/disable matching. Manual Pinning system.
- Websearch pulling
- TTS support
- ASR support


## System Topology & Storage Engine
    * Backend Philosophy: Lightweight Go binary using native net/http and http.ServeMux with standard library plugin mechanisms for LLM providers (e.g., OpenAI). Communication over REST for control states and Server-Sent Events (SSE) for non-blocking stream delivery.
    * Definitions (JSON): Folder with main JSON Templates for universe, characters, etc
    * Consolidated defaults: `templates/defaults.json` holds app bootstrap values and the base party prompts. Universe/character/chat text appends to those bases.
    * Isolated Database Isolation (SQLite with WAL mode): Lazy Closing SQLITE
        * App_Core.db (system): accounts, sessions, system config.
        * `users/<id>/profile.db` (profile): profile, API connections/secrets, promptbook, characters, user lorebooks.
        * Lore Books: per-profile named rule maps with keyword, BM25, turn-count, recursion, and probability conditions. One library surface: `GET /lorebooks` (`return=books|entries|complete`), `/lorebook` (whole book), `/lorebook/entry` (single entry).
        * `users/<id>/Chat_[ID].db`: chat settings + history with Original/Compression/Summary fields + chat lorebook + party tables + current context window state
    * Abstract API Connection using Reference ID
	
## Scopes
	* Application level - defaults.json (bootstrap + base prompts), where global settings exist
	* User Level - Where most defaults exist. User Lorebooks
	* Static Level - Mostly template or static data. Universe and character templates. Promptbook shared instructions. Universe Lorebooks
	* Chat Level - Overrids on inherited data. Chat specific Lorebook and party appends

## Token System
	* Abstract token counter (cl100k_base, o200k_base, SentencePiece, Llama3 tokenizer, etc) based on API connection

## Configured and Adaptive Concurrent pool request system with queue
	* Per API master limit and Per defined connection limit, and a hard limit of one per user/universe/party member
	* Automated reactive throttle system with a pool per unique combination ( baseurl, accountname, model, provider, requesttype ) - automatically scales back to accepted concurrent limits with a slow incremental recovery test system

## ScrollCache
	* Active Target Window Envelope: 24,000 to 40,000 tokens (Optimized to guarantee low Time-To-First-Token latency and limit attention decay).
	* The Allocation Model: RB = Rebuild config with default optimized 16
		* Verbatim Tail Block (Highest Priority): Settings of ( 4000 tokens, 4 turns ) to ( 128000 tokens, RB turns )
			* Default Max Threshold = Min( 12000 tokens, 8 turns ) 
			* Default Min Threshold = Min( 4000 tokens, 4 turns )
			* Calculation = Max ( Min Threshold, Max Threshold )
			* Basically get the smallest of 12k Token or the last 8 turns and make sure there are at least 4 turns of data and 4k tokens.
		* Middle Buffer Block - LLMLingua-2: Settings of (2000 token, 7 turns) to (24000 token, RB turns). Can be disabled.
			* Default Max Threshold = Min( 12000 tokens, and RB turns)
			* Default Min Threshold = Min( 2000 tokens, 8 turns )
			* Calculation = Max ( Min Threshold, Max Threshold )
		* Basically get the smallest of 12k Token or the last RB turns and make sure there are at least 8 turns of data and 2k tokens.
		* Remainder to Turn Summaries
	* The Trigger Optimization Rule: To keep prompt cache processing efficient, the frame avoids shifting on every single turn. Instead, it locks into a static state until a checkpoint boundary is breached:
		* if ( newsession || currentContextTokens >= MaxWindow || scrollTurns >= RB ) { rebuild_payload() } 
	* Context Window Payload & KV-Cache Strategy
		* Utilizes a static building scroll window that moves and rebuilds on triggers
		* Payload
			* Static block - 100% CACHED
				* Global Core Rules (Universe Instructions)
				* User-Specific Deep System Overrides (Finetunes / Meta-prompts)
				* System Instructions (Front-Loaded System Anchor, Functions, Etc)
				* Scenario Instructions
				* Chat defines (Basic User Indentity like name, Static lore from Universe template, etc)
				* Baked References from Triggered Lore Books
			* Scroll Block - Majority CACHED other than new appends
				* Initial Baked History
					* Bucket A Summary Head (Concatenated historical <preplan> blocks up to token remainder limit)
					* Bucket B Middle Buffer (Batch-compiled LLMLingua-2 compressed text strings)
					* Bucket C Base Window (Verbatim chat items excluding the absolute latest 4 turns)
				* Previous Stiched Payload in original order (unsorted to keep cache)
				* New Appends
					* New Triggered References
					* New User Message
			* Transient Block - Rebuilt every pull, late in the prompt
				* Transient-marked lorebook references
				* Probability-fired references (final gate)
			* Volatile Block - Not Cached, Dynamic or Sacrificed to be closer to attention
				* Dynamic Notes / chat state notes (manual today; trackers reuse the same entries)
				* Latest Verbatim chat 4 turns
				* Post Instructions & 
		* Trigger
			* New Session: if (last message chat_sid) = (current chat_sid) && ts_lastactivity within 5 minutes including session_keepalive

## Dual-Engine Narrative Truncation & Compression Pipeline
    A. The Async Mid-Tier Cleaner (LLMLingua-2)
		* Continuously background worker processing turns using LLMLingua-2 and saved into DB. Graceful Fallback on Compression to raw content if rebuild happens before compression finish
		* Compression Settings:
			* Compression rate default 0.65  //should be configurable since .55 to .7 are all sorta valid options
			* force_tokens: for \n, ", ', `, *, :, and active character names //maybe others? probably should be configurable
			* Two Methods: 
				* Background Clientside Processing: Primary Method unless disabled. 
				* @atjsh/llmlingua-2 - https://www.npmjs.com/package/@atjsh/llmlingua-2
				* microsoft/llmlingua-2-xlm-roberta-large-meetingbank - https://huggingface.co/microsoft/llmlingua-2-xlm-roberta-large-meetingbank  //note 512-token context limit
				* Server Background Processing: Backup Method. LLMLingua-2 using Hugot using ONNX Runtime in separate background process. Low priority phase
				*  danielfcramos/llmlingua-2_onnx-output-quantized - https://huggingface.co/danielfcramos/llmlingua-2-onnx-quantized  //note 512-token context limit
			* The Operational Reality: When the rebuild_payload() checkpoint fires, after Verbatim is allocated, compressed turns are then filled in until the max is reached before using preplan summaries
    B. The Front-Loaded System Anchor (<preplan>)
        * Executed directly by the primary LLM at generation start. This acts as a Chain-of-Thought steering mechanism to lock character consistency and track statistics without data drift. System extract outputted preplan as old summaries and fully stripped from the text.
		* The Operational Reality: After everything filled (Verbatim and Compressed), summaries are used to fill in old history
			* Brief 50-100 token target
			* ```
				Chain-of-Thought
				Before generating any response, you MUST open a <preplan> block and update the scene state using strict, high-density telegraphic shorthand. Do not use full sentences, filler words, or conversational prose. 

				Use this exact format:
				<preplan>
				LOC: Location | ACTORS: Name, Name | CHANGES: +Item, -Item | CLOCK: Timer
				</preplan>

				CRITICAL: The <preplan> block must be under 30 words total. Proceed to the main response only after closing the tag. Use telegraphic shorthand (fragments, dropped articles, abbreviated recurring names, Unicode/ASCII symbols) unless ambiguity risk exists.
			```

## Universe cards
	* One folder per universe: `universe.json` plus `characters/*.json` (predefined party members, static assets imported or reset into the profile library; never references) and optional `assets/`.
	* Instruction and post-instruction sets carry `default_toggle` (per-chat starting state) and `required` (always on; per-chat toggles cannot disable it, enforced server-side). Scenarios are single-select and carry instruction/post text, `image_style`, and greeting messages.
	* Prompt text may use `<<< ... >>>` instead of a quoted JSON string; quotes, backslashes, and newlines need no escaping.
	* Cards carry no promptbook or regex references: supplements live in the profile promptbook, and regex rules live in `user.config.regex`.

## Unified Lorebook Architecture 
    * Matches traditional World Info systems but uses a named rule map with per-entry condition scopes and a late transient block.
    * Entry shape (templates/universe/template.json is canonical):
        * Keyed by rule name. `description` and the `keyword` block are required; every other field defaults.
        * `enabled` (default true), `transient`, `priority` (default 1000), `ignore_budget`
        * `scope { chat, instructions, active_party, lorebooks, recursion_max, recursion_only }`
        * `turn_type` (user | universe | any; default user)
        * `match_turns` (default 4), `match_token_window` (default 2000), `match_cooldown`
        * `on_turn_count` (every N turns; 0 disables)
        * `keyword { list, fuzzy }`, `score_match { k, b, tk }` (BM25), `probability` (0-100)
    * Homes (one manager, one API):
        * G1 Chat: Chat_[ID].db `lorebook` table (name-keyed JSON spec rows)
        * G2 Universe: embedded `lorebook` map in `universe.json`, one automatic book per universe name
        * G4 User: profile.db `lorebook_book` metadata + `lorebook` entries; multiple named user books, private to the profile
        * G3 Global is reserved; `/lorebooks` itself is the aggregate view across user, universe, and chat.
    * API shape (three routes, one job each):
        * `scope` is `user` (lorebook = user book name), `universe` (lorebook = universe name), or `chat` (chat = numeric chat id).
        * `GET /lorebooks` lists books. `return=books` (default) gives summaries, `return=entries` adds entry names, `return=complete` adds full entry specs. Filters: `scope`, `lorebook`, `q`, and `chat=<id>` (only books attached to that chat). These are bulk pulls; single-entry arguments are rejected here.
        * `/lorebook?scope=&lorebook=` manages one whole book: GET returns the entry map, POST creates (409 if it exists), PUT replaces, DELETE removes. For chat, pass `chat=<id>` (or `lorebook=<id>`).
        * `/lorebook/entry?scope=&lorebook=&entry=` manages one entry: GET/POST/PUT/DELETE with the entry name required.
    * Chat attachment: the chat book and its universe book are automatic; named user books are attached through `lorebook_refs` on the chat and are the only user books that resolve into that chat's prompt.
    * Condition order: enabled -> scope text -> match window/cooldown -> turn_type -> turn count -> keyword (exact+fuzzy)/BM25 -> probability (final gate).
    * Placement:
        * Static references bake into the consolidated `# References` block on rebuild.
        * New or updated references triggered between rebuilds append to the Scroll Block.
        * `transient: true` and every probability-fired reference land in the late transient block, ordered by priority, so they do not disturb the cached prefix.
    * Trigger Types:
        * Always On (no keywords) - Baked / Rolling Append
        * Match based - Baked / Rolling Append
			* Keyword match system
				* Matching:
					exact
					fuzzy
						* <5 characters: exact match
						* 5+ single words: Levenshtein distance with .85 match
						* Multi-Word Phrase: Token Set Ratio using a sliding window
			* Preliminary vector matching and BM25 matching (k/b/tk)
        * Probability Based - Transient Block only
    * Recursion: `scope.lorebooks` scans matched references; `recursion_max` bounds levels and `recursion_only` requires a minimum level. A cycle guard stops re-matching an entry.
	* Multiple Scopes:
		- Universe Level: From the initial universe static defines, one automatic lorebook under the universe name (G2)
		- User Level: Multiple named user lorebooks, self created or imported from other users (G4)
		- Chat Level: A chat-specific book (G1), plus the universe book and any attached user books. Only attached user books are visible/resolved for the chat.
		- `/lorebooks` is the global aggregate view; G3 is reserved for a future global book.
	* Lorebook format
		* Grouped reference ```
			# References
			## G1
			### R1
			{data}

			### R2
			{date}

			## G3
			### R23
			```
		* References shothand (1-2 Reference) ```
			[G1,R1]
			{data}

			[G4,R3]
			{data}
			```

## LLM Party
    * Natively supported. Party attached to universe. Member 0 = User
	* Source: Can exist in universe templates for import, self created, and imported from other users
	* Instruction scopes (append-only, never replacement):
		- defaults.json `user.party_*`: the base single/group prompt
		- Profile (`user.config.party`): additional appends
		- Chat/party overrides: additional appends
		Universe and character cards never contribute party prompt text. Resolution order is base -> profile -> chat. Each layer appends its non-empty text; the base formatting rules are never removed.
	* Universe response to party:
		- `universe_party_response_method {specialized, max_history_context}` selects Scroll-prefix reuse (cache-safe) or a lean custom payload capped at a token budget.
		- `universe_singleparty_response_pre/post` and `universe_groupparty_response_pre/post` wrap individual/group reactions.
		- `universe_response_party_pacing {select, index}` is a permission line ("allowed to advance...") placed before the post; option lists live in defaults.json, overrides carry the index.
		- `universe_user_response_pre/post` wrap the normal scene reply; deferred mode adds a transient notice naming the committed party turns instead of re-injecting them.
	* Response formats:
		- Grouped: `<turn character="Name">...</turn>` blocks, one per character. `OFFSTAGE` inside a block marks that member absent.
		- Individual: the member's raw response text; a bare `OFFSTAGE` marks the member absent.
	* Flexible
		* Party Response Generation: Individual (concurrent or turn based) or a single consolidated grouped party generation request
			* Generation Triggers (who needs to speak):
				- Turn Counter: 0 = disabled, 1 = Always, 2+ = multiple turns | option for what constitute a turn (universe only, full round rotation, any turn)
				- Probability based
				- Single Turn triggers: keyword name/nickname based
				- Toggled Triggers: keyword name/nickname based toggles the on or manual toggle on | disabled by manual toggle off or special LLM instruction of OFFSTAGE
			* consolidated group request system
				- Designed to consolidate and parse group responses in a specific less cognitive attention friction method possible (xml turn tags)
				- ```
					<turn character="Name">
					*Physical actions or expressions* "Spoken dialogue."
					</turn>
					<turn character="Second Name">
					*Physical actions* "Spoken dialogue."
					</turn>
				```
		* Universe Response Generation: Individual or a single consolidated universe group response or prepended alongside user prompt.
	* Aspect Payload
		1. Universe normal reply to the scene (user, or user + injected party group) - user payload
		2. Party replies to the scene - party payload (history-only; no static instructions)
		3. Optional universe response to party (individual or consolidated) - reaction payload
		4. User prompt as a normal message; deferred party replies injected near it (transient, uncached) - user payload
	* Conceptual Party Flow ```mermaid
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
	* Todo: Expand capabilities for more flexibility in use. Building a chatroom style, freeform style that exist on same level as universe including disable universe generation, and possibly others that can reasonable fit within original design structure.

## Image generation
	* Multimodal support (context to image) and two-stage support (context to image generation text -> image generation)
	* NonBlocking Concurrent generation (still limited by Configured and Adaptive Concurrent request System)
	* Style bias is scenario-scoped: a universe card's active scenario carries `image_style`; switching scenarios switches the bias.
	* Settings precedence: built-in defaults -> `user.config.image` -> active scenario `image_style` -> image target connection -> chat override.

## Chat State Notes
	* Named per-chat notes injected into the prompt: `{name, note, text, section, order, enabled}`.
	* Section placement: `volatile` (default, near the reply), `static` (cached prefix), `transient` (re-rolled every turn).
	* One `# State` block per placement, ordered by `order` then `name`; a chat-level toggle disables all notes.
	* Manual editor: Chat Settings → State; API `GET/PUT /chats/{id}/state`.
	* This is the shared substrate for future trackers (dice, inventory, goals, scene) instead of a new prompt path each time.

## Identity & Naming
	* Universes and characters created through the app carry a UTC date-code prefix: `base36((YY*366)+dayOfYear)`, 3 chars, plus an optional duplicate slot from `[0-9@A-Z]`, then `_display` (`7L7_Mira`, `7L70_Mira`). The prefix is the storage identity (uniqueness, folder, references, exports); every UI label and prompt renders the display name.
	* Manual creation of a duplicate name is a conflict (the reminder); creation never auto-allocates a slot. Imports normalize a missing prefix to the import day, then: identical content -> `duplicate` (no write), same creator + higher dotted-numeric version -> `updated` in place, otherwise `skip|overwrite|copy`; copy allocates the next slot and exhaustion is a 409.
	* Import reports add `duplicates` and `updated` alongside `added|renamed|overwritten|skipped`.

## Sharing & Branching
	* Two sharing layers: JSON bundles (primary, one file per entity, no assets: `/export` + `/import`) and optional `tar.zst` folder archives (`/export/bundle` + `/import/bundle`) for external sharing.
	* Universe archive = primary `universe.json` + prebuilt `characters/` + `assets/` images (+ reserved `lorebooks/`); character archive = primary `character.json` + reserved `images/`.
	* Default archive names are prefixed by kind (`universe_<Name>.tar.zst`, `character_<Name>.tar.zst`); bulk exports use `_all`.
	* Import modes are `skip`, `overwrite`, and `copy`; copy allocates the next identity slot (`7L7_Mira` -> `7L70_Mira`), never a display suffix. Bundles never include secrets.
	* Chat sharing is bundle-dependent and deferred. Chats are duplicated internally by branching: `POST /chats/{id}/branch {turn_id, name}` copies the story through a turn (settings, turns, party, chat lorebook, state notes, images) into a new named chat.

## Deployment (Linux)
	* Static Go binary (`CGO_ENABLED=0`); the target needs no compiler, Node, or SQLite libraries at runtime.
	* Build natively with `scripts/build.sh --target linux-amd64 --tar`, or cross-build from Windows with `scripts/build.ps1 -Target linux-amd64 -Tar`.
	* The package contains `chronicles-server`, `chronicles-dbtool`, `templates/`, `webui/`, and `packaging/` (systemd unit + install/uninstall).
	* `sudo bash packaging/install.sh` installs to `/opt/chronicles-decree` with data in `/var/lib/chronicles-decree` and enables `chronicles-decree.service`.
	* First-run setup is loopback-only: use `ssh -L 8080:127.0.0.1:8080` or a local browser. Configuration is via `/etc/chronicles-decree.env` (`CHRONICLES_DATA`, `CHRONICLES_LISTEN`, ...).
	* See [docs/deploy.md](docs/deploy.md) for upgrade, backup/restore, firewall, and troubleshooting.

## Server API
	- /lorebooks [get] | list books; `return=books|entries|complete`; filters `scope`, `lorebook`, `q`, `chat` (listing only)
	- /lorebook [get / post / put / delete] | `scope=[user,universe,chat]`, `lorebook=[user book name / universe name / chat id]`; whole book
	- /lorebook/entry [get / post / put / delete] | same scope/book args plus `entry=[entry name]`; one entry
	- /chats/{id}/state [get / put] | per-chat state notes; `PATCH /chats/{id}` `{"state": bool}` toggles them
	- /chats/{id}/branch [post] | `{"turn_id":N,"name":"..."}`; copy the story through a turn into a new chat
	- /export [get], /import [post] | JSON bundles (primary); `mode=skip|overwrite|copy`
	- /export/bundle [get], /import/bundle [post] | optional `tar.zst` archives; kind `universe|character`
	- /chats/{id}/jobs/{jobID}/events [get] | resumable per-job SSE stream (`after=<eventID>`)

