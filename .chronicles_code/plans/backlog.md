---
id: pdecr_backlog
status: active
---
# Backlog

single owner for open issues, unscheduled backlog, and deferred decisions. Designs own current behavior; this plan owns what is not built yet. Keep only forward-looking state; no dropped/retracted history. Everything listed or deferred here is approved: build it when it fits technically, without waiting to be asked, unless the item says it waits on the user.

- [ ] 1 Recall old turns: keyword first, then vectors, lore by meaning, web search
  Designed in [retrieval](../../docs/plans/retrieval.md). Phase 1 is on the server; vectors are a low-priority option.
- [ ] 2 Compression companion: calls given up on still run
  A caller that stops waiting (timeout, closed page) does not take its text out of the companion's queue (`serveEngine` in `companion/src/engine.ts`), so the next one waits for work nobody wants. Rare: the server sends one text at a time per profile. A fix drops a waiting call when its request closes; it brings no fixed limits of its own on how many wait or how long.
- [ ] 3 The user in the turn order
  Free-form party: the user as one of the members in line, whose turn is a natural pause; plus a command that pauses the party, which a regex rule can fire.
- [ ] 4 Hint for a swipe
  An optional hint on a new version of a reply that asks for a different direction. Discuss with the user first.
- [ ] 5 Shared label-help copy system
  Unified label-help tooltips/copy across editors and settings; unscheduled. Current UI uses per-field inline help + vendor tooltips + tour/shortcut help.
- [ ] 6 Fields that do not work for the chosen model
  The user's idea for later: in the connection form, grey such a field out and say why. Today `GenerationFields` hides a setting the provider's list leaves out, except Request reasoning, and a stored one says that it is not sent.
- [ ] 7 Debugging mode for volunteer testers
  Needs a [problem report (ddecr_access.34)](../designs/ddecr_access.md) that shows too little first. Off by default and plainly visible while on: records whole exchanges with providers and picture programs (answers, WebSocket messages, `/system_stats` of ComfyUI) and log lines, with a storage limit, one button to delete, and the same `usage.details_days`. Seams: `api.Client.do` (`server/internal/api/transport.go`) and `imageCall.watch`. The report's redaction applies.
- [ ] 8 Self-update of the server app
  The user's idea for later, once changes slow down; they will host it on a Linux mini PC. Read the newest release from `releases` in the [online file (ddecr_access.39)](../designs/ddecr_access.md), which has no entries yet, instead of asking GitHub separately; remind an admin once per new version; an admin setting with three choices: update automatically, check and ask, or never (then GitHub is not asked at all). Steps: verify the download, back up the data, swap the program, restart, and go back to the old version if the start fails. Needs first: published releases that users can reach (not in a private repository), and a tried Linux package with its service file. In a container the app cannot replace itself, so only the reminder applies there.
- [ ] 9 Live debug activity terminal
  Live client activity log/debug terminal; unscheduled. Current Debug surface covers toggles, sync/health summary, and diagnostics links only.
- [ ] 10 Action types and open studies
  Action-type allowlist tightening (client `ActionRequest` vs server allowlist; contract-coordinated) + 3 unstarted deep-dives (card extension authoring, prompt-cache keepalive UI fit, selection-delete semantics).
- [ ] 11 Vectors for recall, and web search in a chat
  Designed in [retrieval](../../docs/plans/retrieval.md); lore by meaning is built, off by default. Vectors are a low-priority option: the user expects little from them.
- [ ] 12 Guided research follow-ups
  Lorebook steps search the web and read pages ([guided (ddecr_library.10)](../designs/ddecr_library.md)). Not tried with a real OpenRouter or NanoGPT account. Not built: a search service the user configures (for local models), research for universe and character steps (`KindSpec.Research`), a separate page reader for wikis that refuse automated readers.
- [ ] 13 Research online (one switch)
  One "Research online" switch on every guided step (universe, scenario, greeting, character, lorebook, lore entry) that remembers the last choice. The user types the brief and generates; the model writes its own searches in an ordinary extra request (no tool calling, so any model works), the app runs them and reads the best pages, and the draft comes back with a small list of sources used. Linking a page or pasting text stay as optional extras. The user does not pick results by hand. Real tool calling only later, if one round of searching proves too shallow. Wanted, but not a small job: today only lorebook and lore entry take sources, and a generation job never fetches pages. Search options, checked 2027-01-01 (recheck before building): Tavily keyless mode (header `X-Tavily-Access-Mode: keyless`, search and extract, limit not published, optional free key gives 1,000 credits a month; queries go to Tavily; its terms speak of "internal business purposes") is the proposed default, <https://docs.tavily.com/documentation/keyless>. Jina Reader reads pages without a key (20 a minute), its search needs a key. DuckDuckGo plus Trafilatura is not local (the search still goes to DuckDuckGo), means scraping result pages that often get bot-blocked, and Trafilatura is Python; the app already extracts page text in Go (`internal/webfetch`). Unconfirmed problem in today's search: OpenRouter says its search server tool, which the app uses, needs a model that supports tool calling (<https://openrouter.ai/blog/announcements/agentic-web-tools/>), so "Search the web" likely fails with other models; its older web plugin works with any model. Not tried with a real account. Scope and purpose: guided generation only, where research has real value: a universe, scenario, greeting or lorebook based on lore the model does not know or knows only in a stale form. Design notes from reading SillyTavern's source (2027-01-01, <https://github.com/SillyTavern/SillyTavern/blob/release/src/endpoints/search.js> and <https://github.com/SillyTavern/Extension-WebSearch/blob/main/index.js>): one shared search function with two ways to call it. The server has a small route per search service, which keeps keys out of the browser; each answer is turned into the same shape (text, links, pictures), trimmed to a size limit and cached. Without tool calling, a hook finds the query by plain text matching, searches and inserts the result into the prompt. With tool calling, the extension registers WebSearch and VisitLinks tools that reuse the same code, and the hook steps aside. Page reading is server-side and blocks private addresses, also through redirects. For us: copy the shared search function, call it from "Research online" first, and add tool calling later as a second way in. A general tool system is only worth building if something besides search needs it, such as RPG-style state or dice. State: Low priority, future consideration.
- [ ] 14 Scanned PDF follow-ups
  Scanned pages go as PDF files to connections that take them ([guided (ddecr_library.10)](../designs/ddecr_library.md)). Not tried with a real provider account. Not built: sending pictures of the pages to models that only read pictures.
- [ ] 15 State and choices follow-ups
  Built: [choices (ddecr_chat.57)](../designs/ddecr_chat.md), the State panel, stored state in post instructions ([extensions](../../server/docs/extensions.md)), and forms in the universe editor for regex rules, storage and displays. Open: choices for scenario greetings. Not tried with a real model. A card's own layout is built ([card-layout (ddecr_library.19)](../designs/ddecr_library.md)); choices could use the same tags.
- [ ] 16 UI choices for the user
  Waits on the user: a permanent New chat button in the top bar (today the Chats page, palette and hotkey have it); one common width for the fields of the connection and API editors (minor).
- [ ] 17 Import from the page of a card site
  Links to a card file work ([sources (ddecr_library.1)](../designs/ddecr_library.md)). SillyTavern also takes page addresses of Chub, JannyAI, Pygmalion, AI Character Cards, RisuRealm and Perchance, each through that site's own interface (read in its `content-manager.js`). Each would need its own code here, breaks when the site changes, and needs a look at the site's terms first.
- [ ] 18 Summaries of several turns
  Not wanted for now (the user): summaries lose things and sometimes mislead, and a range would need a timeline of the story to stay right. The [turn by turn method (ddecr_companion.1)](../designs/ddecr_companion.md) is preferred.
- [ ] 19 Embellishing the user's own message
  [Rewording (ddecr_chat.40)](../designs/ddecr_chat.md) works on replies. The user rarely needs it for what they send themselves.
- [ ] 20 Finding bad replies
  A model as judge and automatic regeneration are not wanted (the user): low value for the added wait. Idea for when scripting grows: a scripted measure of a reply that may run commands, such as `/reword <what to fix>`. Today a regex rule can do that for what a pattern finds.
- [ ] 21 Rewording with real models
  Tried on four short passages: Gemma 4 E4B plain and Luchador on this computer (four tries each), and through NanoGPT Gemma 4 12B, 26B A4B, 31B Novelist, DeepSeek V4.1 Flash and Claude Sonnet 5.6 (two tries each). What was good enough is in the [online file (ddecr_access.39)](../designs/ddecr_access.md). Speech stayed word for word everywhere. Left out: 31B Novelist (about 50 seconds a reply, three of eight rewordings failed at the provider) and Sonnet (good, but more than 100 times the price of 26B A4B, and its summaries were not tried). The current summary instruction is tried on the two local models only, not on the cloud models. Models still guess now and then who a "she" is. Not tried: `trim`, whole chats.
- [ ] 22 Card repository
  The user's idea for later: a place to browse shared cards and import them, in the style of chat.ai, unless a community makes one first. Not designed. Seven universes that could be its first entries are in [card-repository](../../docs/plans/card-repository/): Asymmetric Social Deduction, Chronicle Sim, Dual Layer Persona, Dungeon, Economy Transformation, Fracture Horizon, and Temporal Causality.
- [ ] 23 SillyTavern group greetings
  `group_only_greetings` become ordinary greetings, with a warning (`server/internal/sillytavern/map.go`). Decide whether a greeting can be limited to chats with a party.
- [ ] 24 Docker server follow-ups
  The compose file and guide are built ([guide](../../packaging/container/README.md)). Not built: a published image, so a server can pull it instead of building it (waits on the user's OK for a pre-release); Node.js in the image, for compression and lore matching by meaning on the server; an ARM image (low priority: the user's server is x86-64).
- [ ] 25 Linux service file
  `systemd-analyze verify` was never run on the installed unit.
- [ ] 26 Restoring a backup with several users
  Low priority (the user's idea). Once an admin starts a restore, everyone else is signed out. While it runs, they land on a small static page that says the server is restoring a backup, refreshes itself, and leads to the login when it is done.
- [ ] 27 Provider ecosystem
  Optional tool-calling adapter; tool capability metadata.
- [ ] 28 Entity CRUD affordances
  Entity reset. Backup download not offered.
- [ ] 29 Outbox full-CRUD coverage (deferred decision)
  Optional result-wait contract for records/library/settings/media mutations; currently blueprint narrowed to actual split.
- [ ] 30 Sidecar device choice
  Low priority: the sidecar runs the int8 models on the CPU. GPU inference needs other model builds (fp16) and per-platform runtimes, one of which needs an npm install script that setup does not run.
- [ ] 31 Speech follow-ups
  Reading aloud is built on both sides ([speech (ddecr_media.46)](../designs/ddecr_media.md), [composer (ddecr_uibehaviour.15)](../designs/ddecr_uibehaviour.md)). So are picking a voice from the provider's list, hearing it, and a connection Test that makes sound. Without a speech connection the browser's own voices read. Tried 2026-12-30 with NanoGPT (Kokoro, OpenAI, ElevenLabs, Gemini, MiniMax and xAI voices). Not tried: a real OpenRouter, OpenAI or Groq account, a local speech server, browser voices outside Chromium on Windows. Not built: the speech APIs of xAI, Mistral, Google Gemini, MiniMax and Novita, which are not OpenAI-shaped, and the cost of most NanoGPT voices in the usage list (their price is per thousand characters and is not read).
- [ ] 32 Transcription by a provider
  Dictation in the composer uses only the browser's recognition, never tried with a real microphone. Not built: sending a recording to a transcription address (`/v1/audio/transcriptions`), which NanoGPT offers and KoboldCpp with a Whisper model loaded.
- [ ] 33 Pictures and sound inside chat replies
  A chat connection keeps the text and reasoning of a reply; pictures or sound a model sends along are dropped. Pictures come from image connections and sound from `tts` connections. Voices that exist only through chat with audio output were not looked for in depth.
- [ ] 34 Stored-request capture/replay
  Raw-body replay seam + bounded capture store; optional/deferred.
- [ ] 35 Reference pictures on local programs
  Built for ComfyUI: Kontext, Qwen Image Edit 2509/2511 and own workflows ([picture programs (ddecr_media.16)](../designs/ddecr_media.md)); nobody here has a card strong enough to try the edit models. Not built, low priority: built-in ComfyUI steps for IP-Adapter (needs the ComfyUI_IPAdapter_plus nodes and files that fit the checkpoint), FLUX.2, FLUX.3 Klein and Qwen Image 2.1; anything for Automatic1111, Forge and SD.Next.
- [ ] 36 Visual cues in lists
  Idea, not built: an icon per kind in the lorebook, promptbook and quick reply lists.
- [ ] 37 Pictures of cards
  Not built: cropping (no component in use does it). Avatars load the full picture; small versions made by the server are worth it if long lists get slow.
- [ ] 38 UI data layer: gallery mirroring
  Entity gallery media is read per window. No event reports a gallery change, so a mirror adds a record kind and keeps the same loading, error and re-read code; worth it once the server announces gallery changes.
- [ ] 39 Release tag/publish
  Pre-releases only, alpha or beta by condition, and none before it is agreed with the user. 1.0 waits until the user has tested it fully and says so.
- [ ] 40 UI test stability (nuxtui)
  `src/views/__tests__/PopoutView.media.test.ts` self-dialog `waitFor([data-media-*])` timeout widened to 5s (lazy module import); watch for repeat under CI load. Presence smoke case: chat-open pin-to-bottom can report a scroll intent that consumes the 10s presence leading edge, so the pointer report lands as the +10s trailing flush; poll widened to 16s; watch for repeat.
- [ ] 41 Prompt cache: measurements and a planned tail break
  See [prompt-cache-tail](../../docs/plans/prompt-cache-tail.md). Roleplay experience comes before caching.
- [ ] 42 Six low-priority code quirks with unknown cause and effect
  See [quirks](../../docs/plans/quirks.md), with the user's comments.

- [ ] 43 At 1.0: fold the schema migrations into one base schema
  First bring the user's own database up to date. The user sets up the new repository themselves.

## Issues

- [ ] i1 Browser compression residuals
  Built ([compression (ddecr_uiinternals.9)](../designs/ddecr_uiinternals.md)). Open: (1) one manual real-browser reload cache-survival confirmation (headless Chromium `Cache.put` env failure only) -- if it fails, open an OPFS-backed model store issue; (2) fp16/WebGPU path blocked until an ORT >= 1.30 webgpu build is bundled (q8 always WASM per EP policy); (3) browser model cache eviction policy unspecified. State: Residuals open.
- [ ] i2 Account switch (multi-user only)
  A log out ends the worker and empties the database, but a request already under way can outlive an account switch without one. A session generation should cover sending, aborting and late writes (`ui/nuxtui/src/sync/worker.ts`, `rpc-methods.ts`, `outbox.ts`).
- [ ] i3 Firefox on Android
  The message box could stand behind the on-screen keyboard, and text at the bottom of a new chat could flicker. The page now shrinks for the keyboard there ([design (ddecr_uishell.17)](../designs/ddecr_uishell.md)); not yet tried on a phone, and whether it also ends the flicker is unknown. State: Try on a phone.
