---
id: ddecr_media
kind: design
---
# Pictures, music and speech

## Images and media <!-- id: ddecr_media.1 -->

**Purpose.** Generate, store, and serve images attached to chats and entities. Images are first-class history items beside chat rows (anchored to a turn, never chat log rows) and gallery assets on entities. One media store and one shared history position scale serve both.

refs: server/internal/images/, server/internal/media/

### Model <!-- id: ddecr_media.2 -->

- **Image row (`chat_image`):** id, `position` on the shared history scale, `anchor_turn_id` (nullable boundary row id of the anchoring turn; NULL = detached/dangling; absent explicit anchor defaults to the latest boundary row via `chat.Manager.LatestBoundaryRowIDTx` or NULL when no boundary rows exist, never a non-boundary fallback), `variant_of` group root (empty = root), status (`queued | generating | ready | error | cancelled`), origin (manual/raw/scene), prompt/negative/focus/width/height/seed/steps/cfg/provider/model, `file_width`/`file_height` (the size read from the file that came back, `media.ImageSize`; width and height stay what was asked for, so a regenerate asks for the same; absent for pictures from before chat migration 18), relative storage path/mime, error, timestamps/revision. `storage_path` is server-internal (`json:"-"`; never in artifact events or API DTOs). Explicit anchors validate through `chat.Manager.ValidateBoundaryRowTx`. Branch copies rows anchored/positioned within the copied prefix and their media files with compensating copy; deleting a turn takes the pictures anchored to it out of the story and keeps them (`removed`, below), except a group root whose variant belongs to a turn that stays; chat delete removes owner media via the chat delete hook.
- **Id and tags:** a chat picture has a `short_id`, unique in the chat, and tags, like a gallery picture, and rules find both the same way (command-expressions.md (ddecr_chat.46)). The metadata edit changes them; an empty id keeps the old one.
- **Save to gallery:** `POST /chats/{id}/images/{imageID}/gallery {entity_kind, entity_id, tags?, avatar?}` copies a finished picture with its tags, or with `tags` in their place; `avatar` puts it first. A generated gallery picture keeps how it was made (`made`: whole prompt, negative, size, seed, steps, cfg, provider, model), in archives too; the note stays the user's.
- **Variants:** action `image.regenerate {image_id, overrides?}` creates a new row with `variant_of` = group root id and overrides; the source row is untouched. Action types are chat `image`, `image.regenerate`, entity `image.generate` (cancel is a queue control action).
- **Removed pictures (`removed`):** a picture whose turn, or whose version of the reply, was deleted or replaced stays in the chat's Gallery under "No longer in the story", with its file, until the user deletes it there or deletes the chat. It has no anchor and no reply, shows in no turn, is no background and is left out of branches, still counts toward the media limit (ddecr_media.10), and the user can put it back on a turn. Only a row without a file and not being made is deleted with its turn. One still being made is finished for the Gallery.
- **Automatic pictures:** with `image.auto_every` N (profile, chat override; 0 = off) every Nth main reply (in a free-form party every Nth reply of anyone) queues an ordinary `image` action once the reply is finished, so a failed picture never fails the reply and Stop on the reply does not touch it. A card's rule and the `<image>` tag in a reply ask in the same way. The row names its reply in `reply_row_id` (empty = made by the user) and its prompt reads the story up to that turn. It belongs to the version of the reply it was made for: that text's marks name it (`chat.TextMarks.Pictures`, shown for the selected text as `meta.pictures`), so a swipe back shows it again and an edit keeps it. A new reply for the turn takes the automatic pictures that no version names any more out of the story and sends each changed row in its stream, unless they have variants; a waiting one whose version is not shown stops before the image is paid for. A regenerated picture counts as the user's.
- **Limit of automatic pictures** (`internal/images/limit.go`, `AskPicture`, the rule itself in `internal/autolimit`; the one gate for every picture nobody asked for by hand): at most `image.auto_max` in `image.auto_turns` turns (0 = no limit) and none in the `image.auto_rest` turns after one, for the whole chat or, with `image.auto_per_speaker`, for the universe and each party member. A turn is a main reply; in a free-form party every reply. The count is read from the picture rows and the queue each time, so swipes, deletions and branches need no bookkeeping; failed and deleted pictures take no room, and one that waited counts from the turn it was made in. Pictures made by hand are never held back and take no room.
- **Daily maximum** of an image connection (`options.daily_max`, 0 or absent = none, never sent): `made_day` in the profile database counts the pictures a connection made today, however they were asked for (`provider/image_day.go`; the day is the server's). Once it is reached, a picture nobody asked for by hand is not made and not kept waiting; its finished job says so in Activity, and the chat shows nothing. By hand always works. Pictures under way at the same time in other chats can pass it by a few. `GET /connections/{id}/images-today` is the count beside the setting.
- **A picture without room waits** as a mark on the text it was asked for (`chat.TextMarks.Picture`, not sent to clients or taken from an imported file), so it goes with a swiped or deleted reply. Pictures show where the story is: only the newest waiting one of a lane is made, after the first reply that finds room, and none once a later reply has its picture.
- **Prompt on the reply's prefix:** the prompt writer can send the last reply's prompt (static section, history, appends) with the image instructions at the end, so the provider reads most of it from its cache (`ScrollEngine.ImagePromptOnReply`). It does so only when known prices make that cheaper than the separate history, the connection bills by use, and the cache is probably alive (`cachekeep.ShareIsCheaper`); otherwise `image.max_turns`/`max_tokens` shape a separate prompt. The shared form is read-only: it stores no entry and no response id.
- **In-place regenerate:** `image.regenerate` with `in_place: true` replaces the picture of the named row. The row keeps its id, position, anchor, and variant group (`overrides.anchor_turn_id` is rejected), and keeps its old picture and fields until the new picture is stored under a new file name; one commit then switches both, and the old file is removed. A failed or cancelled run changes nothing and reports only on the job. A row deleted meanwhile fails `not_found`. The replaced picture cannot be restored.
- **How characters look:** the sheet's `appearance` goes into every picture prompt that shows the character, so they look the same from picture to picture (`internal/images/looks.go`). Known characters are the user's, the party, and the universe's own; of two with one name the party member counts. A character is found by the whole name or one distinctive word of it, case-sensitive (`lore.NamesIn`): "Ada" finds Ada Lovelace; a title or a word shared by two characters does not count.
  - *The prompt writer* gets the block `image-characters` before the focus: the user's character, present party members, and everyone named in the turns it reads. It describes those who are in the picture and may follow what the story changed. When the image connection can send their avatars, it is also told to use their names, because only the avatar of a named character goes along.
  - *A written prompt* (`/image ...`, the `<image>` tag) gets one line per character it names, "Name: appearance". The line is stored with the prompt. A tag without names gets nothing, so the shipped `image_trigger` asks for names.
  - *A gallery picture* of a character uses `appearance` in place of the description, and adds it to a written prompt; one of a universe adds the characters it names. What the picture dialog shows is sent as written (mode `raw`).
  - Raw mode and regenerate send the prompt exactly as shown.
- **Size at a cloud model** (`internal/provider/image_size.go`): OpenRouter and NanoGPT list the sizes a model takes (`modelinfo.Listed.Sizes`/`Aspects`; at OpenRouter only for a model that takes no size in pixels). The width and height become the nearest of them, by shape first and then by the number of pixels: `1024*1024`, `16:9`, or a name such as `1k` with the nearest `aspect_ratio`. `auto` is sent when it is all there is, nothing when no listed value can be read. A model without a list gets the pixels.
- **Reference pictures** (`internal/images/references.go`): an image connection with `options.send_avatars` (off by default, never sent itself) sends avatars along, so characters look like themselves. They are the avatars of the characters the finished prompt names (as under "How characters look"; no Appearance text is needed), and for a card's picture first its own. The prompt that is sent ends with a line saying who is on which picture; the stored prompt does not have it. A raw chat prompt takes none. PNG, JPEG and WebP only.
  - *How many:* what the provider's image list says of the model (`modelinfo.Listed.References`, 0 = takes none; read again when a model is not known). Without a figure 16 at OpenAI, 1 at the routers. The user's character comes first, then the party, then the universe's own.
  - *Where:* the protocol frames `api.Request.References`: OpenRouter `input_references`, NanoGPT `imageDataUrl`/`imageDataUrls`, OpenAI-compatible `images` at `/images/edits` in place of `/images/generations`. A protocol takes part by implementing `api.ReferenceProtocol`; others are never given any, and their connections do not show the switch. Which picture programs (ddecr_media.19) do is said there.
  - *Leaving one out:* `without_avatars` (`"kind:id"`) on the action; the chat picture keeps the list, so making it again leaves them out too. `POST /media/picture-avatars` answers whose avatars would go along with a prompt.
  - The record of the call keeps the request without the picture data. A chat connection that draws takes no references.
- **Picture of a card:** `POST /media/picture-prompt` answers the prompt for a character or universe as it is sent in the request, so a card with unsaved changes works too; nothing is stored. A character gives its looks; a universe its setting (never the creator's notes, which are advice to the player): the first scenario's instruction, else its greetings, else the first instruction set, at most 500 characters, ended at a sentence, with `{{user}}` as "the main character". The style is added; the profile's image prompt texts are not, since they address the model that writes prompts. A client shows the text for editing and submits it as `image.generate` with mode `raw`, a size, and `tags` such as `expression:joy` for the new gallery picture (next to `generated`).
- **Avatar:** the first picture of a gallery stands for its owner. "Use as avatar" is a reorder, so there is no second field to keep in step. `GET /media/avatars` lists the first picture of every gallery that has one, and as `covers` those of scenarios.
- **Cover of a scenario:** `scenarios[].cover` names a picture of the card or its characters by id or tags, looked up like a stored value (`pictures.Find`, `space.ScenarioCovers`). It is for people: no prompt, picture prompt or guided step gets it. A cover that names nothing is left out.
- **Row editing:** REST mutations (`PUT /chats/{id}/images/{imageID}` prompt/negative/focus metadata, `PUT .../anchor` set or detach boundary anchor, `POST .../move` before/after row or image neighbor (409 onto a position a running reply holds), `DELETE .../{imageID}` leaf delete, `POST .../group-delete` variant-group delete) run through `images.Manager` inside one held chat WriteTx with revision CAS (`expected_revision` -> 409 `{current}`), reject `queued|generating` rows and root-with-variants single delete with 409 `{current}`, move on the shared position allocator with row/image collision details, and compensate byte cleanup on rollback. REST mutations emit no scroll invalidation or `artifact` events. `width/height/seed/steps/cfg/provider/model` remain immutable generation provenance (change via `image.regenerate`).
- **Target locks and payload validation:** admission canonicalizes chat/entity image target locks via `images.ResolveTargetLock` (`generation.Options.TargetLockResolver`): variants lock to group root, absent/default anchors resolve exactly like execution, so equivalent image targets conflict and distinct anchors do not; an automatic picture locks to its own id, so it refuses no picture made by hand and no second one its reply asked for; shared image payload types/validators live in `generation/image_payload.go` and serve admission, `images.ValidateAction`, and execution.
- **Entity gallery (`entity_media`):** pictures, and tracks (music.md (ddecr_media.38)), stored on the owning entity, each with a `short_id` for people, cards and commands: unique in the gallery, made from the first tag and a number (`joy-2`), changeable, and kept by archives (character/universe; a character bundled with a universe uses the universe kind with the id `<universe id>.<key>`): file, tags, note; caps constants (`media.MaxGalleryFileBytes=8MiB`, `MaxGalleryTags=32`, `MaxGalleryTagRunes=64`, `MaxGalleryNoteRunes=500`) validate file types/sizes and normalize tags (trim/dedupe/cap) and note (trim/cap); add/update/delete/import/export through the media manager's entity-media owner; catalog assets through `catalog.AssetPort` (`ImportAssetsTx` inside catalog/entity delete tx); entity delete cleaner runs with the delete tx and removes gallery rows + owner dir. A gallery has one user order (`position`; new assets append; archives keep it as manifest order). Bulk operations are one transaction each: `POST .../media/bulk` (multipart `file`/`image` parts with shared tags/note; at most 256 files within the server body limit), `POST .../media/tags` `{asset_ids, add?, remove?}` (a delta, so no revisions; changed assets get a new revision), and `POST .../media/reorder` `{asset_ids}` (complete permutation; asset revisions unchanged).
- **Media store (`internal/media`):** root `<spaceDataDir>/media/`, relative paths `<kind>/<owner>/<name><ext>`: chat images `images/<chatID>/<imageID><ext>`, entity gallery `gallery/<entityKind>/<entityID>/<assetID><ext>`, spoken parts `audio/<chatID>/<audioID>.<ext>` (speech.md (ddecr_media.46)); containment guard (reject `..`/absolute/backslash/NUL/symlink escapes), root-handle opens with Lstat-open handle verification, read/write/delete/copy/delete-owner; post-commit cleanup failures are queued, reported, and retried rather than swallowed; closed MIME-to-extension set (png/jpeg/webp/gif; sniffed from bytes, unsupported rejected) is the single owner (`DetectImageMIME`/`MIMEExt`). Delivery byte routes set `Content-Type` from MIME and a private cache header (gallery `private, max-age=3600`; chat images `private, no-cache` with an `ETag`, because an in-place regenerate changes the picture behind the URL; no-store errors), stream bytes, and reject traversal; future static host reuses the same path contract. How a gallery stands in an archive: libraries-sharing.md (ddecr_library.4).
- **Tx compensation (`internal/media`):** tx-scoped gallery methods use storage commit hooks: import writes/inserts in tx, deletes replaced old files only after commit, and removes new/restores overwritten files on rollback or commit failure; `AssetCleanerTx` deletes rows in tx and owner dir after commit; `ResetTx` removes owners after commit; `Delete` deletes row CAS and bytes atomically (byte failure rolls row back; commit failure restores bytes). Cleanup retries are idempotent.

refs: server/internal/autolimit/, server/internal/generation/image_payload.go, server/internal/images/limit.go, server/internal/images/looks.go, server/internal/images/references.go, server/internal/media/, server/internal/provider/image_size.go

### Pipeline <!-- id: ddecr_media.3 -->

1. Admission (chat `image`/`image.regenerate` actions and entity `image.generate` actions on the owner action queue, streaming.md (ddecr_chat.18)) resolves settings (the chat's own values, copied from the profile when it was made -> the size, steps and CFG the image connection sets, since they belong to its model -> per-row/action overrides; entity images read the profile; the general steps and CFG are for picture programs: a cloud model, which picks its own or refuses them, and a ComfyUI workflow of the user's own get only those the connection sets) and snapshots them once into the image job; `generation.Options.ValidateAction` rejects bad targets/config before an action record exists (target not found 404; validation/not_configured 400). Backend is a closed set selected from connection snapshot `Type`: `image` -> the program's own API for picture programs (ddecr_media.16), else OpenAI-style `/images/generations` two-step (GPT image models get no `response_format` and no `style`, which they refuse; their style goes into the prompt); `chat` -> native chat-completions image modality (`modalities:["image","text"]`); `koboldcpp`/unsupported protocols fail typed; no silent fallback. Profile `image.connection_id` stays image-type; a chat's or action's `connection_id` may select a chat-type native connection.
2. Execution selects the backend; the image call and the prompt writer retry refusals and obey the pool like text calls (generation.md (ddecr_chat.27)), but a failed download of a finished image is never retried as a new generation; `mode` defaults `scene`, `raw` requires a prompt and skips text generation (origin `raw`), and any non-empty explicit prompt skips text generation. Empty-prompt chat images resolve the image-text capability role connection (profile `image.text_connection_id`, live chat override `image.text_connection_id` clears to profile default; missing default blocks typed error) through the scroll `image-textgen` profile (`ScopeID:"image"`, own cache entry/response chain; the prompt is built for that connection's context size (not the chat's override), `image.max_tokens` limits the written description and `image.max_turns` caps history turns); entity `image.generate` without a prompt builds a deterministic one from the card and the style (see Picture of a card) with no chat scroll entry/response chain. Style bias layers override in fixed order (built-in empty -> profile `prompting.image.style` -> active scenario `image_style` -> target connection stored image options `style` -> chat sparse `image.style`), empty layers inherit, resolves once per job into the admission snapshot, and is injected into the prompt-writing style block and the provider request `style` field; scenario `image_style` (`universe.Scenario.ImageStyle`) stays. Entity `image.generate` is generic over character and universe owners and stores the result in the owning entity's gallery. The prompt text and resolved fields persist on the row before the provider call so failed generation records what was attempted.
3. Every committed row transition (`queued`, `generating`, `ready`, `error`, `cancelled`) emits an `artifact` event and is included in the job snapshot without `storage_path`; finish writes bytes to the media store then conditionally transitions the row to `ready`; cancel records `cancelled` and suppresses `image_error`; a late finish/error never overwrites `cancelled`; provider image bytes are sniffed by the provider without a parallel allowlist and validated against media's closed MIME set at the executor (unsupported formats map to a typed upstream error with no bytes/asset persisted); entity `image.generate` creates the gallery asset on success and leaves no asset on failure; canceled entity asset cleanup failures are logged and joined onto the cancel error.
4. Reads: paged rows by position/turn (chat state snapshot carries newest page; older pages via REST); image bytes served with a private cache header.

### Public links <!-- id: ddecr_media.4 -->

- A link shows one picture (chat image or gallery asset) to anyone who has it: `GET /public/media/{token}`, no account. It is the only route that serves profile content without a session, so it is off until an administrator sets `sharing.public_links`; switched off, no link works, and switching it on again revives those not revoked.
- `POST /public-links {kind: chat|character|universe, owner_id, media_id, expires_at?}` returns the address once; only the hash of its 256-bit token is kept. `GET /public-links` lists live links and drops dead ones; `DELETE /public-links/{id}` revokes. Restoring a backup deletes every link, since it may hold ones revoked later.
- Rows live in the system database (`public_link`): the request has only a token, which must name the account before a profile can be opened. Deleting the account deletes them; a disabled account's do not work.
- Each row records which picture it was made for. A deleted picture or chat, an in-place regenerate, or an import over a gallery ends the link at once, because the recorded picture no longer matches.
- The answer is the picture's bytes only, `noindex`, cached one minute. Every link that does not work answers the same 404; too many from one address answer 429, while working links are always served. Logs never contain a token.

### History positions <!-- id: ddecr_media.5 -->

- Image rows share the chat's REAL position scale with chat rows; the chat manager owns one position allocator for both tables, defaulting to a gap after the current maximum.
- Insert/move/rebalance is one operation across the merged chat+image sequence (never renumber image positions into a collision with turns).

### Ownership <!-- id: ddecr_media.6 -->

| Concern | Owner | Rule |
|---|---|---|
| Image rows, status transitions, history positions | chat/image manager | single writer; conditional status updates |
| Generation execution | generation + image pipeline | job-owned; settings snapshotted at admission |
| Public links | `internal/publiclink` | sole writer of `public_link`; holds no picture |
| Bytes and paths | media store | relative paths, containment guard, owner cleanup |
| Entity gallery assets | entity-media manager | asset normalization and entity-owned collection |

refs: server/internal/publiclink/

### Invariants <!-- id: ddecr_media.7 -->

- **Making media is background work and never holds up the chat.** Pictures, scene backgrounds, music and read-aloud run in lanes beside the replies (streaming.md (ddecr_chat.18)). What waits does so on purpose: a picture asked for during a reply waits for the reply it shows, a free-form party waits for the voice (ddecr_party.1), and the user's own limits on calls at once count for everything.
- **A picture belongs to one turn.** The turn is fixed when it is asked for, or for one asked for during a reply when that reply is done, so turns added meanwhile do not change its place or its prompt. A picture whose turn is deleted while it waits is not made.
- Image rows never enter the chat log, prompt, or scroll; they anchor to a turn by id and interleave by position only.
- Settings are snapshotted at admission; execution never re-reads later edits.
- Per-row status transitions have one writer (conditional update): a cancelled row is never overwritten by a late finish/error; deleting a row is refused while `queued|generating` (409 `{current}`); a queued `image.regenerate` targeting a deletable source row is not cancelled; it then fails `not_found` with "the image to regenerate was deleted".
- Prompt text is persisted before the provider call; a failed generation still records what was attempted. An in-place regenerate is the exception: its row describes the picture it holds.
- Backend selection is a closed set; no silent fallback between native and two-step modes.

### Failure modes <!-- id: ddecr_media.8 -->

- Missing/invalid provider config -> typed error before job start; provider failure -> `image_error` plus row error unless cancelled.
- The media limit (ddecr_media.10) of the profile is reached -> refused before the provider is asked.
- Unsupported provider image MIME (e.g. bmp/svg) -> typed upstream error; no bytes or entity asset persisted.
- Two-step prompt writing fails -> job error; no partial asset.
- Byte write fails -> row error; no dangling path; delete removes the row and, once that commits, the file; a chat with a missing file still branches; store failure keeps row and bytes consistent.
- Import/cleaner rollback or commit failure -> post-rollback hooks restore/remove files so rows and files stay in sync; commit removes replaced files only after commit.
- Entity image cancel cleanup failure -> logged and joined onto the cancel error, never silently dropped.
- Concurrent finish/cancel/delete -> conditional transitions prevent clobbering and resurrection.

### Future hooks <!-- id: ddecr_media.9 -->

- **Gallery:** in-place edit, tag presets, history.
- **Editing a picture by prompt:** there is no such mode; it needs a provider call that takes a picture.

## Media limit <!-- id: ddecr_media.10 -->

**Purpose.** An administrator can bound how much space the media files of one profile take. Off by default, and out of the way for a single user, who still sees how much space the files take.

### Model <!-- id: ddecr_media.11 -->

- **One number per account:** `account.media_limit_bytes`, 0 = no limit. `media.new_profile_limit_bytes` of the system config (ddecr_storage.8) is copied into each account an administrator adds; changing it never touches existing accounts, and the account of the first setup has no limit.
- **What counts:** every file of the profile's media store (`users/<id>/media`): pictures and backgrounds of chats, spoken audio, galleries and avatars. The databases (chats, lore, cards, settings) neither count nor stop: text is never refused.
- **What does not count:** the server's shared folder (it belongs to nobody), backups, speech previews and uploaded documents (never stored).
- **What an administrator sees:** the total and the limit of each account. The profile itself also sees the kinds and its largest chats and cards, and every chat with spoken audio (`GET /account/media`).

### The check <!-- id: ddecr_media.12 -->

`media.Store` is the one place that saves files, so it holds the check and the count:

| Call | For | At the limit |
|---|---|---|
| `Write` | uploads, imports, copies between cards | refused when the file does not fit |
| `Room`, then `WriteAdmitted` | a file somebody pays for: a picture or speech being made | refused before the provider is asked; once begun it is kept, so a total can pass the limit by the files under way |
| `Fits`, then `WriteAdmitted` | a card import that replaces a gallery | counts the files it replaces as free |
| `Copy` | the pictures of a branch | never refused, but counted: a chat goes on |

- The refusal is `media_limit` (413) with `limit_bytes` and `used_bytes`, and says what to do.
- **By hand** (a picture, a regenerate, an upload, an import): the caller gets the refusal at once. **By itself** (a picture a reply asked for or every Nth reply): the job ends without a row and with a note in Activity, like the daily maximum of a connection.
- **Speech** already made plays on; a new part ends its job with the refusal.
- **Imports** keep their all-or-nothing rule: a file, a card or a chat whose pictures do not fit adds nothing. A profile file reports the entry and goes on with the next.
- **A restore** replaces the files on disk and never asks. What is above the limit afterwards stays, as it does when a limit is lowered: nothing is ever deleted because of the limit.

### Counting <!-- id: ddecr_media.13 -->

- The store counts its folder when somebody first asks, and from then on adds and subtracts with each change under one lock. A deleted folder or a failed change makes the next question count again, so the number cannot drift.
- An administrator's list counts the folders of all accounts, open or not.

### Ownership <!-- id: ddecr_media.14 -->

| Concern | Owner |
|---|---|
| Count, check, wording of the refusal | `internal/media` (`usage.go`) |
| The limit of an account and the default of new ones | `internal/auth`, system config |
| Joining the two | `internal/space` (`Options.MediaLimit`) |

refs: server/internal/auth/, server/internal/media/, server/internal/space/

### Future hooks <!-- id: ddecr_media.15 -->

- Music and any later media call `Room` before a paid call and save through the same store; a new top folder is a new kind by itself.

## Picture programs <!-- id: ddecr_media.16 -->

**Purpose.** Make pictures with a program the user runs: Automatic1111 and what kept its API (Forge, Forge Neo, SD.Next), ComfyUI, SwarmUI, and KoboldCpp's picture model. Such a program needs several calls for one picture (queue, progress, result, cancel), so its protocol implements `api.LocalImageProtocol` and runs the whole exchange. The server makes the calls, also to `my-computer`.

### Rules <!-- id: ddecr_media.17 -->

- Protocols: `a1111`, `comfyui` and `swarmui` make pictures only; a connection of another type is refused on save. `koboldcpp` answers chat and, for an image connection, pictures through the same `/sdapi/v1` code as `a1111`.
- One request makes one picture. Typed values are `prompt, negative_prompt, width, height, steps, cfg_scale, seed, sampler, scheduler, style, workflow`; what is unset is not sent. The style is added to the prompt unless the prompt has it. `extra_params` go into the program's own request (for `a1111`, `override_settings` is merged, for example `forge_additional_modules`).
- `GET /apis/{id}/image-choices?model=` lists samplers and schedulers, and the size SwarmUI states for a model. SD.Next has no schedulers of its own to choose.
- Login: a secret written `name:password` is sent as HTTP Basic; a SwarmUI token as its `swarm_token` cookie.
- Progress goes to the job (`image_percent`, `images_ahead`; streaming (ddecr_chat.18)). Without it the picture is made all the same. For SwarmUI it is `current_percent`, the step the model is at; its `overall_percent` jumps back and forth. The picture's tile and the gallery show it, with a Cancel button.
- Cancel stops only the app's own picture: SwarmUI by session, KoboldCpp by key, ComfyUI by id after looking whether that one runs. `a1111` stops whatever runs; a picture someone else makes in the program at that moment is stopped too.
- `a1111` makes one picture at a time and does not tell which. The server therefore sends the app's pictures there one by one and holds the others back (`sdLine`): progress and cancel are those of the right picture, and one cancelled while it waits is never made.
- Test makes no picture. It looks for the model, the sampler and, for ComfyUI, every node and file the workflow names, and names what is missing.
- Requests at once: a new API for any program on the user's own computer or network, text and pictures alike, starts with a visible 1; a hosted one starts empty. This is the user's decision, not an arbitrary number: most local programs can queue, but many requests at once share one graphics card and overload it. It is a prefilled field, changed or emptied at will; the server itself sets no limit, except that `a1111` takes pictures in turn. With 1, party members reply in order and see each other's replies (party (ddecr_party.1)).

### ComfyUI workflow <!-- id: ddecr_media.18 -->

Without one of the user's own, a built-in workflow runs any checkpoint, or an edit model (below), and leaves nothing in ComfyUI's output folder. The option `workflow` holds one in API format; the format of ComfyUI's screen is refused with the way to export the right one.

- Values are put where they belong by following the links: from the sampler or guider to the texts, the seed, the empty picture and the model loader. `%prompt%`, `%negative_prompt%`, `%width%`, `%height%`, `%steps%`, `%cfg%`, `%seed%`, `%sampler%`, `%scheduler%` and `%model%` in a node place a value by hand and go before that. A workflow in which nothing takes the prompt is refused on save.
- What is not set keeps the workflow's own value. The model `workflow` keeps the models it names. The seed is always new unless set, because ComfyUI makes nothing for a workflow it has just run.
- Of several pictures the one of the last node that saves is taken, else the last preview.

### Reference pictures <!-- id: ddecr_media.19 -->

Avatars go along (`send_avatars`, images and media (ddecr_media.1)) only where the program itself paints from them, so that a face is kept without more models or plugins of the app's choosing.

- **SwarmUI:** `promptimages`, for the architectures its model page describes as made for references (`swarmReferences`: Flux Kontext, Flux.2, Flux 3, Qwen Image Edit and 2.1, MiniMax H3). Its model list names the architecture, so every other model takes none; for those SwarmUI uses a prompt picture as a loose hint. Kontext and the first Qwen Image Edit must be marked by hand in SwarmUI.
- **KoboldCpp:** `extra_images`, at most four. It does not say whether the loaded model paints from references, and with one that does not it starts from the avatar instead (img2img); the help at the switch says so.
- **ComfyUI, edit models:** for FLUX.1 Kontext (one avatar) and Qwen Image Edit 2509 and 2511 (up to three) the server builds the workflow itself, after ComfyUI's own templates (`comfy_edit.go`). They are known by file name; text encoder and VAE are looked for by the names they are published under, and a missing one is named. The picture has the size asked for, not the avatar's. Kontext keeps CFG 1 and guidance 2.5 whatever is set; for Qwen the templates use CFG 3 to 4 and 20 to 40 steps, to be set on the connection. Not tested with a real program.
- **ComfyUI, own workflow:** one with a Load Image node: those with "reference" in their title, else the only one. Of several without a title none is used, since one may hold a pose. The pictures are uploaded to ComfyUI's temporary folder and repeat when there are more nodes than avatars. A picture without avatars keeps what the workflow names. Any other model with a built-in workflow takes none, and the picture is made without.
- **Automatic1111, Forge, SD.Next:** no switch. Starting from a picture (img2img) copies its pose and composition, not a face. Faces need the ControlNet extension with IP-Adapter models in Automatic1111 and Forge, and face models in SD.Next. Forge Neo has edit models, but through img2img, with several pictures in a script of its own, and only while a setting there says so.

refs: server/internal/api/comfy_edit.go

### Tests <!-- id: ddecr_media.20 -->

Tested with stand-ins (`internal/api/local_images_test.go`), and on 2026-12-27 by hand with SwarmUI, its ComfyUI and Forge Neo: pictures, progress, cancel. Not tried with a real program: KoboldCpp's pictures, SD.Next, the edit models in ComfyUI and SwarmUI.

refs: server/internal/api/local_images_test.go

## Character expressions <!-- id: ddecr_media.21 -->

**Purpose.** Show a picture that fits the feeling of each reply, like the expression sprites of SillyTavern. The model names the feeling with a command that never shows in the text, or keywords in the reply do.

refs: server/internal/expression/, server/internal/pictures/

### Model <!-- id: ddecr_media.22 -->

- **Pictures are gallery pictures.** One tagged `expression:<name>` (for example `expression:joy`) on a character sheet or universe card is a feeling that speaker can show. Names are free: letters, digits, `_`, `-`; case and spaces are normalized. Several pictures may share a name. There is no second picture store and no fixed list of feelings.
- **A reply stores the name, not the picture**, in `meta.expression` of the chat row. The picture is looked up when shown, so a changed gallery changes old turns too. The name belongs to one text: every variant keeps its own, an edit or a continuation keeps it, and branches and exports carry it.
- **Speakers:** the character sheet of the party member that wrote the row, else the universe card. A member without a sheet, and the user, have none.
- `GET /chats/{id}/expressions` lists the speakers (`member_id` empty for the card) with `pictures: [{name, media_id}]` in gallery order, as `chosen` the pictures that replies show by id, and `random` from the setting.

### Choosing <!-- id: ddecr_media.23 -->

| `expressions.mode` | Who chooses |
|---|---|
| `auto` (default) | the model; keywords when it named nothing usable |
| `model` | the model |
| `keywords` | keywords |
| `off` | nobody; only the command by hand |

The mode belongs to the chat, copied from the profile when it is made (creation defaults (ddecr_storage.10)).

- **Model:** while a speaker of the call has pictures, `prompting.scene.expression_writer` is added to the volatile tail after the action writer, with `{{expressions}}` listing what each speaker of this call can show. It is never part of the cached prefix. The model answers `<expression>name</expression>`, a registered action tag (actions.md (ddecr_chat.34)) that runs `/expression name` on the reply after its commit.
- **Keywords:** `expressions.keywords` is a list of `{name, words}` in the profile. The feeling whose words occur most often in the reply wins, the later one on a tie. A name is a keyword of itself, `laugh*` matches the start of a word, and only feelings the speaker has pictures for are considered.
- **Command:** `/expression [turn=<id>] <name>|<picture id or tags>|none` in the composer (newest reply by default), in a response regex rule, or from the model. A rule can therefore map any pattern to a feeling. Text that is no feeling of the speaker is searched for as in `picture()` (command-expressions (ddecr_chat.51)), first among the speaker's own pictures, then the card's, and the reply stores the id of the picture found. A rule whose search finds nothing (`/expression {{= picture("...") }}`) changes nothing.
- A reply with no feeling chosen has no `meta.expression`; the display shows the speaker's picture for `neutral`, and without one keeps the speaker's last feeling.
- **Several pictures of one feeling:** `expressions.several` in the profile shows the `first` in gallery order (default) or a `random` one. The random pick follows from the reply and its version, so it stays the same without being stored.

### Events <!-- id: ddecr_media.24 -->

The reply's `commit` event goes out before its commands run. When a feeling or choices (ddecr_chat.57) were set, a second `commit` event without a stage carries the same row with the new `meta`; rows are upserts by id. A change by command answers `row_change` with `{row_id, expression}`.

### Ownership <!-- id: ddecr_media.25 -->

| Concern | Owner |
|---|---|
| Names, detection, speakers, the command | `internal/expression` |
| `meta.expression` and its variants | `internal/chat` (`marks.go`) |
| Pictures and tags | `internal/media` |
| Tag, hiding, command order | `internal/commands` |
| Settings and prompt data | `internal/space` (`expression_hooks.go`) |

refs: server/internal/chat/, server/internal/chat/marks.go, server/internal/commands/, server/internal/expression/, server/internal/media/, server/internal/space/, server/internal/space/expression_hooks.go

### Invariants <!-- id: ddecr_media.26 -->

- The tag never reaches the client or the stored text, also when the model leaves it open (the rest of that line is dropped) or the reply is stopped inside it.
- A chat without expression pictures costs nothing: no prompt text and no change to a row.
- An expression never changes text, prompts, summaries, or the prompt cache.

### Failure modes <!-- id: ddecr_media.27 -->

- A name the speaker has no picture for: typed error on the job, the reply stays; keywords then decide in `auto`.
- A suppressed reply (no row) has nothing to set: the command fails, earlier replies stay as they are.

### Future hooks <!-- id: ddecr_media.28 -->

- Expressions for the user's persona; a card whose narrator voices several cast members could name the character in the tag.

## Backgrounds <!-- id: ddecr_media.29 -->

**Purpose.** Put a picture behind the messages that fits where the story is. A card's rules or the user choose it; the model only writes the fixed format that the card asks for and is told nothing about pictures.

### Commands <!-- id: ddecr_media.30 -->

Both work in the composer, in quick replies, and in regex rules (actions (ddecr_chat.34)), also on cards without stored values.

- `/background [turn=<id>] <picture id or tags> [pick=random|<n>] [opacity=<1-100>] [fit=fill|fit|stretch] | none` shows a picture that exists. Every tag must match, as in `picture()` (ddecr_chat.51). `pick` counts from 0; without it the first is taken. A random pick is made once and stored. `none` clears. From the composer, `opacity` or `fit` alone changes the background that is there.
- `/scene [turn=<id>] [<place>[, <time or weather>]] [new]` shows a picture of a place, and has one made when there is none. `new` always makes one. Without a place (composer only) it makes one of where the story is now.

A rule whose search finds nothing changes nothing.

### Model <!-- id: ddecr_media.31 -->

- **The reply keeps it**, in `meta.background` (`picture`, `opacity`, `fit`) of the chat row, per version: a swipe, an undo or a deleted turn brings the one before back. The background of a chat is the one of its last reply that names one.
- A name whose picture is still being made, failed, or is gone is passed over, so the background before it stays until the new one is ready; `before` keeps those of the same reply.
- `GET /chats/{id}/expressions` returns it as `background`, resolved to a gallery or chat picture.
- **The user's settings win.** They live in the app's appearance settings: whether backgrounds show at all (off by default), the opacity of one that names none, and the highest any gets.

### Finding a place <!-- id: ddecr_media.32 -->

`/scene` looks at the pictures of the card and of the chat, not at those of characters. It compares loosely (`internal/pictures/place.go`): case, order, plurals and filler words such as "the old" do not count. When several pictures are of the place, time and weather choose between them, then the newest one made in the chat. In doubt it reuses.

refs: server/internal/pictures/place.go

### Making a picture <!-- id: ddecr_media.33 -->

- The picture goes through the normal scene path (images-media (ddecr_media.1)): the text model writes the description, with `prompting.image.background` in place of the focus, and the picture style is added. It is as large as the pictures of the chat and never taller than wide, without the looks or avatars of characters, and saved in the chat with the place and the rest as tags, so the next visit finds it.
- By a rule it happens only while the chat has `image.scene_backgrounds` on (off by default, copied from the profile). It shares the limit of automatic pictures; while there is no room, the newest request waits. By hand it always works and is not limited.
- **Views of a place** (`image.scenes_per_place`, 1; 0 = no limit): with more than one, a rule that brings the story back to a place shows a view it has and makes another, until there are that many. Views that fit equally well take turns, and the one that shows stays while the story does. Without room in the limit no view waits.
- A place whose picture is still being made waits for that one. `/scene` asks for the requests that wait or run, then reads the pictures, so one that starts or finishes meanwhile is never made and paid for twice.

### Display <!-- id: ddecr_media.34 -->

The page color lies between the picture and the messages, so at most 10% of the picture shows under text, and quiet text uses a stronger color. The composer is opaque. A new picture replaces the old one once it is loaded. Backgrounds are listed in the Media panel, not under turns; the composer's menu makes a new one.

### Ownership <!-- id: ddecr_media.35 -->

| Concern | Owner |
|---|---|
| Parsing | `internal/commands` (`background.go`, `scene.go`) |
| Choosing and resolving | `internal/expression` |
| Comparing places | `internal/pictures` |
| `meta.background` and its versions | `internal/chat` (`marks.go`) |
| Asking for a picture, the limit | `internal/images` (`scene.go`, `limit.go`) |
| Drawing, readability | UI (`ChatBackground.vue`) |

refs: server/internal/chat/, server/internal/chat/marks.go, server/internal/commands/, server/internal/expression/, server/internal/images/, server/internal/images/limit.go, server/internal/pictures/, ui/nuxtui/src/components/chat/ChatBackground.vue

### Invariants <!-- id: ddecr_media.36 -->

- A background never changes text, prompts, or the prompt cache.
- Text on it stays readable whatever the opacity: the UI lays the page color between them.
- A failed picture shows only in Activity.

### Future hooks <!-- id: ddecr_media.37 -->

- A background per universe or chat that shows before a rule names one.

## Music <!-- id: ddecr_media.38 -->

**Purpose.** Quiet music behind a chat that follows the mood of the story, from tracks the user or a card brings, or that a music model makes. It is the sound version of backgrounds (ddecr_media.29). The app ships no tracks. What comes next: [plan](../../docs/plans/mood-music.md).

refs: server/internal/music/

### Tracks <!-- id: ddecr_media.39 -->

- A track is a gallery asset with a sound type (`entity_media`, images-media (ddecr_media.1)): MP3, Ogg, FLAC, WAV or AAC, at most 20 MiB. Its name is the asset's note, taken from the file name.
- Three galleries hold tracks: that of a universe, the user's own music (kind `profile`, id `music`), and that of a chat (kind `chat`) for tracks made in it. Tracks and pictures of a universe are listed apart, and code that wants a picture never gets a track.
- **Mood** is the tag `mood:<name>`, **category** the tag `category:<name>`. A track may have several of each, and the names are free. Any other tag is for card rules. Categories are for the user's own music only.
- **Sound** (`seconds`, `loudness`, `ends`) is measured once by a browser, when the track is added in a list or else when it is first played, and kept with the track. It is no edit: the revision stays.

### Which tracks play <!-- id: ddecr_media.40 -->

- **Who chooses** is `music.mode`: `off` (default: no music, no button, commands of rules ignored), `me` (the user), `choose` (the story, among tracks that exist), `create` (as `choose`, and new ones are made). The chat holds it, copied from the profile at creation.
- `music.categories` is which of the user's own tracks a chat plays; none means all. Copied the same way, changeable in the chat at any time. A universe's tracks always count.
- A request is a mood, or the id or tags of a track. The universe's tracks come first, then the chat's, then the user's own; the first group with a match wins and its matches take turns. When no track has all the words, the first word alone decides. Case, `_` and `-` do not count.
- `/music [turn=<id>] <mood>|<track id or tags>|none [new]` works in the composer, quick replies and regex rules (actions (ddecr_chat.34)). `none` is silence, `new` has a track of the mood made.
  - **By hand** it is a choice for the chat (`music.pick`: what and when). It switches music on when it is off, and holds until the story names the next mood. A mood no track has is an error.
  - **By a rule** it counts only under `choose` and `create`, and is kept by the reply in `meta.music`, per version: a swipe or a deleted turn goes back to the mood before. A mood no track has changes nothing.
- Under `choose` and `create`, a reply without a mark uses the feeling found for it (expressions (ddecr_media.21)) when a track has a mood of that name.
- **The AI learns of it only when asked to**, as with pictures. The shipped rule `music_tag` turns `<music>mood</music>` into `/music mood` and hides it. What makes the AI write the tag is either a card's own instruction or the shipped promptbook entry `Music trigger`, which the user attaches, or the entry `Music for the scene` of the shipped lorebook `Occasional instructions`. It lists the moods there are tracks for, under `create` also those that can be made (`music.moods`, command-expressions (ddecr_chat.46)), names what plays, and sends nothing while the story does not choose or no track has a mood.
- `GET /chats/{id}/music` answers mode, categories, the tracks the chat may play, what it plays now with the ids that fit, the moods being made (`making`), and those asked for with too few tracks (`wanted`).

### Making a track <!-- id: ddecr_media.41 -->

- **Connection type `music`:** NanoGPT (`/audio/speech` with a music model) and KoboldCpp (`/api/extra/music/prepare`, then `generate`). Options: `seconds`, `daily_max`, `during_chat`, `extra_params`. The profile's `music.connection_id` is copied into new chats.
- **Actions:** `music` on a chat, `music.generate` on a universe or, for the user's own music, on the profile-wide queue. All are job kind `music`, last in priority, in a side lane: no reply and no other work of the owner waits for them. The track is stored where it was asked for, with its prompt and model in `made`.
- **The prompt** is the mood, its sound text (`prompting.music.moods`), the words after the mood in the tag (`<music>tense, slow drums</music>`), the scenario's `music_style`, the profile's `prompting.music.style`, and "background music, instrumental". No model writes it. `POST /music/prompt` returns it for the user to change.
- **Guided:** the kind `music` writes several prompts from a wish in one text call. The user sees and changes them before anything is made.
- **For the story** (`create`), a committed reply that names a mood with too few tracks has one made when all of this holds; else the player offers the mood with "Make now":
  - The mood is in `prompting.music.moods`. A closed list keeps "uneasy" from becoming a track beside "tense".
  - Fewer than `music.per_mood` tracks have it, counting every track the chat may play, and none is being made.
  - `music.auto_max` in `music.auto_turns` and `music.auto_rest` have room (limits (ddecr_media.1)), and so have the connection's `daily_max` and the media limit (ddecr_media.10).
  - Tracks may be made during a chat: `during_chat`, or without it any connection but a program at the same address as the one that writes the chat. Such a program does one thing at a time, so the next reply would wait for the whole track.
- What the user asks for by hand passes all limits but the media limit.
- **A track made in a chat** is deleted with it, and a branch gets its own copy. `POST /chats/{id}/music/{assetID}/keep` moves it to the user's own music, with categories and a new id; that chat goes on playing it whatever categories it plays.

### Playing <!-- id: ddecr_media.42 -->

The client plays; the server only says which tracks fit.

- Two sound elements fade over in two seconds. The next track begins where the measured one gets quiet, not after its silent end.
- Loud tracks are turned down to an even level; quiet ones are never turned up.
- A voice that reads goes first: music drops to a quarter and comes back.
- One window plays. Where the browser wants a press before sound, any press starts it.
- Volume and pause belong to this browser. Muting all sound pauses the music; it goes on where it was. Next and Back play in this window, also after a pause.

### Archives <!-- id: ddecr_media.43 -->

A universe exported as `.zip` leaves its tracks out unless `?music=1` asks for them, because tracks are often not the user's to share. They lie in `media/` with the pictures. A chat's archive takes its pictures and its own tracks along, and `?pictures=0` or a missing `music=1` leaves them out; the export dialog of a chat has a switch for each, both on. Such a file says what it left out, so overwriting a chat with it keeps what the chat has.

refs: server/internal/media/

### Ownership <!-- id: ddecr_media.44 -->

| Concern | Owner |
|---|---|
| Files, tags, order, sound figures | `internal/media` (`track.go`) |
| What fits, what plays now, the moods to choose from, `/music` | `internal/music` |
| Prompt, limits and the job of a new track | `internal/music` (`make.go`) |
| Calls to music services, count of a day | `internal/provider` (`music.go`, `made_day.go`), `internal/api` (`music.go`) |
| Parsing | `internal/commands` (`music.go`) |
| `meta.music` and its versions | `internal/chat` (`marks.go`) |
| Playing, fading, measuring | UI (`stores/music.ts`, `shared/music.ts`) |
| Prompts and tracks made ahead, until kept or thrown away | UI (`stores/trackMaker.ts`) |

refs: server/internal/api/, server/internal/chat/, server/internal/chat/marks.go, server/internal/commands/, server/internal/media/, server/internal/media/track.go, server/internal/music/, server/internal/music/make.go, server/internal/provider/, server/internal/provider/made_day.go, ui/nuxtui/src/shared/music.ts, ui/nuxtui/src/stores/music.ts, ui/nuxtui/src/stores/trackMaker.ts

### Invariants <!-- id: ddecr_media.45 -->

- Music never changes text or the cached part of a prompt, and never holds up a reply.
- A received card never makes a sound by itself.
- A sound never becomes an avatar, cover, or expression.
- No music service is called unless the user chose `create`, wrote `new`, or pressed a button that says so.

## Speech <!-- id: ddecr_media.46 -->

**Purpose.** Read committed rows aloud, with a voice per speaker. Audio is derived data: it never changes a row, the prompt, or a turn, and it can always be made again.

refs: server/internal/speech/

### Model <!-- id: ddecr_media.47 -->

- **Connection type `tts`:** the OpenAI-style speech endpoint of the `openai`, `openrouter`, and `nanogpt` protocols (`{model, input, voice, response_format}` in, audio bytes out). A local server that speaks the same API, such as Kokoro-FastAPI, is an `openai` API with its base URL. Connection options: `voice`, `response_format` (`mp3`, `opus`, `aac`, `flac`, `wav`; raw PCM cannot be chosen because browsers cannot play it), `speed`, `instructions`, `extra_params`.
- **Action `speech {row_id}`** on the chat queue, job kind `tts`, between text and image in priority. It runs in a lane of its own beside the chat's other actions, and its target lock is the row, so neither a reply nor speech waits for the other. A missing row (404) or no usable connection (400) is refused before it is queued.
- **Format:** with none chosen, `mp3` is asked for, except where a voice refuses it: `wav` for Gemini at NanoGPT and OpenRouter and for Groq; raw PCM for HeyGen at OpenRouter, which the server wraps as WAV (rate from the content type, else 44.1 kHz mono).
- **Services without this address:** xAI, Mistral, Google Gemini, MiniMax and Novita speak through APIs of their own, and Fireworks and ArliAI document no speech, so a `tts` connection to them fails (their documentation, 2026-12-30).
- **Jobs:** NanoGPT answers ElevenLabs models with a ticket instead of sound (`status: pending`, `runId`). The call asks `/api/tts/status` until the job is done (at most 3 minutes) and downloads the sound from the address it names, with the guard of picture downloads.
- **Parts:** the row's selected text is cut at sentence ends into a short first part and longer following ones, spoken in order, so sound starts early without a streaming protocol. All parts of one reading use the connection as it was when the job started; a change to it counts from the next reading. Each finished part is an `artifact` event `{kind: "audio", row: {id, row_id, part, parts, text, voice, mime}}`; bytes come from `GET /chats/{id}/audio/{audioID}/bytes` (Range supported).
- **Text:** markup, tags, code, and pictures are dropped. `speech.read` is `all` or `dialogue` (only quoted text). A text with nothing to say ends the job with `parts: 0`.
- **Voices:** the speaker's voice is the character sheet's `voice` for a party member or the user's persona, else the universe card's `voice`, else the connection's. When `speech.narrator_voice` is set, text outside quotes uses it.
- **Voice list:** `GET /apis/{id}/voices?model=` gives `{voices: [{id, name?}]}` for a speech model: `/audio/voices` of a local server (Kokoro-FastAPI), `supported_voices` of OpenRouter's speech models, `supported_parameters.voices` of NanoGPT's. A provider without a list (404, 405, 501) or a model that names none gives an empty list. The list is a help for picking; any typed name is sent as it is.
- **Preview `speech.preview {connection_id, voice?, text?}`** on the profile-wide queue (`POST /guided/actions`), job kind `tts`: a tts connection says one short text (at most 300 characters; a sample sentence when empty). The job announces `{kind: "audio_preview", row: {id, connection_id, text, voice, mime}}` and its outcome is `{audio_id}`; bytes come from `GET /speech/previews/{audioID}/bytes`. Each preview is a new provider call, so it also proves that the connection works. The newest few stay in memory only.
- **Settings:** `speech.connection_id`, `speech.read`, `speech.narrator_voice`, `speech.auto` of the chat, copied from the profile when the chat is made (creation defaults (ddecr_storage.10)) and read when the job runs. `speech.auto` (new replies are read by themselves, off) is only kept here: the client asks for each reading (composer (ddecr_uibehaviour.15)).

### Storage <!-- id: ddecr_media.48 -->

- `chat_audio` holds one line per spoken part, keyed by the hash of connection, model, options, voice, and text. Playing a row again, or after swiping back to an earlier variant, asks the provider for nothing.
- Bytes are at `audio/<chatID>/<audioID>.<ext>` in the media store; the type is sniffed from the bytes and anything that is not playable audio is a provider error.
- Audio of a deleted row is not served from that moment. Its file goes with the next speech job of the chat or with the chat itself (audio of rows a running regenerate may put back stays), as does audio of a row whose text, voice, or connection changed.
- `DELETE /chats/{id}/audio` and `DELETE /account/media/audio` (all chats) remove the lines and files and answer with the bytes freed. A reading under way goes on and keeps the parts it makes from then on.
- A branch starts without audio; exports carry none.

### Ownership <!-- id: ddecr_media.49 -->

| Concern | Owner |
|---|---|
| `chat_audio`, parts, voices per part, previews, the job | `internal/speech` |
| Provider call, options, voice list | `internal/provider`, `internal/api` |
| Settings and the speaker's voice | `internal/space` (`speech_hooks.go`) |
| Files and audio types | `internal/media` |

refs: server/internal/api/, server/internal/media/, server/internal/provider/, server/internal/space/, server/internal/space/speech_hooks.go, server/internal/speech/

### Failure modes <!-- id: ddecr_media.50 -->

- A failed part ends the job with its error; the parts before it stay and are reused by the next try. So does the media limit (ddecr_media.10), before the provider is asked.
- Cancel stops before the next part. A cancel that names no action takes the reply first. Closing the window does not stop the job.
- The chat is deleted while it is read: the provider call stops and the job is cancelled.
- The row is deleted while it is read: the job is cancelled and keeps nothing new.
- Voice names belong to a provider. After switching connections, voices the new one does not know are refused by it with its own message.

### Future hooks <!-- id: ddecr_media.51 -->

- Cost: each call is in the usage list (ddecr_providers.24) by characters and seconds of sound.
