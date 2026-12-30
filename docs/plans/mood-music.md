# Mood music

**Purpose.** Quiet music behind a chat that follows the mood of the story. It is the sound version of [backgrounds](../../server/docs/backgrounds.md): the user presets tracks, and a permission says whether the AI may choose among them, may also have new ones made, or neither. Nothing here is built.

**Rule: side work never holds up the story.** Music takes the path of pictures: the model writes a command and goes on, the reply is committed, the work runs as a job of its own, and the result shows up when it is there. No tool call, no waiting for a result ([actions](../../server/docs/actions.md#invariants)).

## What the user sees

| Place | What is there |
|---|---|
| Chat | A note button in the composer's control row while music is on (in its menu when narrow). It opens the player: track and mood, back, pause, skip, volume, a list of moods to pick from, and who chooses. While music is off, the composer's menu has `Music` to switch it on for this chat. |
| Universe editor, Gallery | A `Music` section under the pictures: upload, play, id, tags, note, order. Later `Make a track`. |
| Library | `Music`: the user's own tracks for every chat, in the same gallery component. |
| Settings > New chats, and Chat settings (the Speech tab becomes `Sound`) | One closed group `Music`: who chooses, the connection, and the limits of generated tracks. |
| Settings > Prompts | The line the AI gets, the list of moods, and the general sound of generated tracks. |
| Connections | The type `music`, and its place under Defaults. Only once tracks can be made. |

**Who chooses** is one setting, `music.mode`, held by the chat and copied from the profile when the chat is made. It is the on switch too, so there is no second one:

| Value | Meaning |
|---|---|
| `off` (shipped default) | No music, no button, no prompt text. A received card never makes a sound by itself. |
| `me` | The user picks a mood or a track. It plays on until they pick another. |
| `choose` | The story picks among the tracks that exist. |
| `create` | As `choose`, and a mood that has too few tracks gets a new one. |

Switching music on in the player starts with `me`. What the user picks by hand holds until the next mood the story names.

## Tracks

- **A track is a gallery asset with a sound type.** Same table (`entity_media`), store, short id, tags, note, order, `made` record, bulk tags and archive. New: sound types in the gallery (`media.DetectAudioMIME` exists), a larger limit for them (20 MiB; a picture keeps 8), Range on the gallery byte route, and a gallery owner `profile` for the user's own tracks.
- Code that takes gallery assets for pictures (avatar, covers, `picture()`, expressions, places) filters by type in the one query that lists them, so a sound can never become an avatar.
- **Mood** is the tag `mood:<name>`, like `expression:<name>`; a track may have several. Names are free. Other tags, such as `tavern`, are for card rules.
- **Which tracks count**, in this order: the universe's own; those made for this universe in a chat; the user's own. The first group with a track of the mood wins. Several tracks of one mood take turns.
- **A generated track goes to the user's own music**, with the universe it was made for, never into the card: a card does not change by itself. `Keep on the card` copies it there, as Save to gallery does.
- **Archives:** `music/` beside `media/` in the `.zip`, with file names as tags. The export asks `With music` separately and off, because a user's own tracks are often not theirs to share.

## Choosing

- **Command:** `/music [turn=<id>] <mood>|<track id or tags>|none [new]` in the composer, quick replies and regex rules. `none` is silence until the next mood. `new` makes a track.
- **The reply keeps the mood, not the track**, in `meta.music`, per version, as `meta.expression` does. A swipe or a deleted turn goes back to the mood before. The player picks the track, so a new track needs no change to a row.
- **Sources** in `choose` and `create`, first one wins: a card's rule with `/music`; the `<music>` tag of the reply; the feeling already chosen for the reply, if a track has a mood of that name. The last costs nothing and needs no word list of its own.
- The same mood again changes nothing: the track goes on. A mood without a track also changes nothing.
- Under `off` and `me`, rules and tags are ignored; the tag is still stripped.

## What the AI is told, and what it costs

- One line in the volatile tail beside the expression writer, only in `choose` and `create`, only in the main reply of the story, and only when there is something to choose:
  `Music now: calm. When the mood of the scene clearly changes, end the reply with <music>mood</music>, one of: calm, tense, battle, sad.`
- About 40 to 60 tokens of input per reply (estimate) and about 10 of output when the mood changes. The tail is rebuilt every turn anyway, so the cached prefix is untouched. `off` and `me` cost nothing.
- In `create` the list holds the profile's moods (`prompting.music.moods`, shipped: calm, cheerful, romantic, sad, mysterious, tense, dark, battle, triumphant) as well as those with tracks, and the tag may add a few words about the sound: `<music>tense, slow drums</music>`. A name outside the list makes nothing. A closed list is the first guard against near-duplicates: "tense", "uneasy" and "nervous" cannot become three tracks.

## Making a track

- **Ahead:** `Make a track` on the universe or in the user's music: mood, text to edit, length. Stored where it was made.
- **During a chat:** `create`, `/music <mood> new`, or `Make another` in the player. The chat keeps playing what it has; the track joins its mood and plays when the current one ends, if the mood is still that, or the next time it comes up.
- **No model writes the prompt.** It is put together from the mood, the words from the tag, the scenario's `music_style`, the profile's `prompting.music.style`, and "instrumental, background music, no vocals". A picture needs a written scene; a mood does not, and this saves a call.
- **Job:** kind `music`, below pictures in priority (text > tts > image > music), in a lane beside the chat's actions like speech. No table of its own: the job holds the state, the finished track is a gallery asset, and `made` records prompt, model, length, universe, chat and reply. The usage list gets the call with its `audio_seconds`.

### One gate for pictures and music

Pictures already have every limit but one. The gate leaves `internal/images/limit.go` for a small package that decides for both; pictures and music only say what they ask for and what was made before. What is asked for by hand never passes through it.

| Limit | Pictures today | Music | Default |
|---|---|---|---|
| How many of one name | A place has one picture for good, unless `/scene ... new` | Tracks per mood: with that many for this universe, a request plays one of them. Higher gives variety, one more each time the mood comes back. | 1; empty = no limit |
| Turns between two | `image.auto_rest`, shown as "Rest in turns" | the same | 0 |
| At most x in y turns | `image.auto_max`, `image.auto_turns` | the same | no limit |
| Each speaker alone | `image.auto_per_speaker` | not used: music belongs to the story | - |
| At the same time | Requests at once of the connection or API | the same field, shown in the form of this type | 1; empty = any |
| In a day | `daily_max` of the connection | the same; `image_day` becomes a count per connection of any type | no limit |
| The same one is already being made | dropped, for places | dropped, for moods | always |

- **The only new limit is "how many of one name".** Backgrounds get it too, as pictures per place: with 1 they work as today, with 3 a tavern visited often gets up to three views. Pictures of a moment (`<image>`, every Nth reply) have no name to count by, so it does not apply to them.
- **Without room** is the one difference: a picture waits, since it shows where the story is; a request for music is dropped, since the mood comes back. The gate answers "no room" and the asker decides.
- The settings stay separate values (`image.*`, `music.*`), because a track and a picture differ in price and use. Both hold the same block of fields, and one form component draws it.

**Easier to find.** The rest between pictures exists, but its label "Rest in turns" sits in the Images tab of Connections, where nobody looks for it. So, with the gate:

- The block is called `Limits` in both places and reads in this order: Turns between, At most / in turns, For each place (or mood). "Rest in turns" becomes `Turns between pictures`.
- The defaults for new chats move from Connections > Images to Settings > New chats, into closed groups `Pictures` and `Music` beside each other; Connections keeps what belongs to a connection. Chat settings shows the same groups under Images and Sound.
- The closed group says what applies in one sentence, as `autoPictureSummary` does today: "At most 1 every 5 turns, 3 turns between". The daily maximum is named there with a link to the connection that holds it.

This part is useful for pictures alone and can be built first.

## Connection type `music`

A type of its own, as `tts` is: the model lists, the test and the default role differ from speech, and a voice makes no sense for it. Fields: model, length in seconds (120), requests at once, daily maximum, other options (JSON).

Read on 2026-12-30; no paid call was made.

| Service | Request | Length | Price of 2 minutes | State |
|---|---|---|---|---|
| NanoGPT | `POST /audio/speech` `{model, input}`, sound bytes back: the call `tts` already makes. Music models are those with `output_modalities: ["music"]` in `/audio-models?detailed=true`. | By model, most up to 5 minutes. How to ask for a length is not documented. | ACE-Step 1.5 Turbo $0.012, Stable Audio 3 Medium $0.04, Lyria 3 Pro $0.08, Lyria 4 $0.11, ElevenLabs $1.20 to $1.50 | First |
| KoboldCpp 1.109+ | `POST /api/extra/music/prepare` with `caption, lyrics, instrumental, duration`, then its answer to `/generate` with `use_mp3`. `/api/extra/version` says `music`. | ACE-Step: 10 seconds to 10 minutes | Own computer | First |
| ComfyUI | Built-in steps for ACE-Step 1.5 (`EmptyAceStep1.5LatentAudio` has the seconds) or the user's own workflow, through the code of [picture programs](../../server/docs/picture-programs.md). Reading sound from its results is new. | as above | Own computer | Later |
| OpenRouter | Lyria only, through streamed chat completions with `modalities: ["text", "audio"]`. The documentation names PCM16 for streams, other programs report MP3 for Lyria. Needs one real call first; raw PCM would need an encoder. | 30 seconds, or 45 seconds to 5 minutes | $0.08 to $0.10 | Later |

### Is it too slow for roleplay?

Too slow to wait for, fast enough beside the story.

| Where | Time for a track | Source |
|---|---|---|
| 8 GB card, ACE-Step 1.5 Turbo | 10 to 18 seconds for 2 minutes | estimate in the makers' [guide](https://github.com/ace-step/ACE-Step-1.5/blob/main/docs/en/ace_step_musicians_guide.md) |
| RTX 4060 8 GB | about 15 seconds for two tracks of 90 seconds | one user's [report](https://dev.to/techeducareer/creating-original-game-music-with-ace-step-1pcl) |
| KoboldCpp, RTX 3090, 10 seconds of music | 17 seconds with Low VRAM, 3 without | [KoboldCpp](https://koboldcpp.net/docs/features/music/) |
| Online | typically 30 seconds to 3 minutes | [OpenClaw](https://docs.openclaw.ai/tools/music-generation) on several services |

**Beside a chat model on 8 GB: usually not.** KoboldCpp measured a peak of 5.6 GB with Low VRAM and 11.3 GB without; the makers' table shows 7.2 GB in use on an 8 GB card. A chat model that fills the card leaves no room for that. It works with a small chat model, one that runs partly on the processor, or a chat model online. KoboldCpp also takes one request at a time: while it makes a track, a reply from the same program waits, which would break the rule at the top. So:

- A track is not started while a reply of the profile is queued or running on the same API, and the connection form says that a reply sent meanwhile has to wait.
- For a local chat model the form recommends making tracks ahead, or an online music service.

Not known: whether KoboldCpp can stop a track under way, and its real times on an 8 GB card.

## Playing

- **Two `<audio>` elements** that fade into each other over about two seconds. No service promises a seamless loop and MP3 adds silence at its ends; the fade hides both. Web Audio could loop exactly, but holds the whole decoded track in memory and is reported to stop when a phone locks.
- **Reading aloud** goes first: music drops to a quarter of its volume while a voice plays, and comes back. Music is not a speaker in `stores/sound.ts`; it listens to it.
- **First sound needs a click.** Browsers block sound before the page was used, also after a reload. The button then shows that a press is needed, as reading aloud does.
- **One window plays.** The one where it was started; others show the state and can take over. `BroadcastChannel` carries it, because Web Locks need HTTPS.
- **Plain HTTP** is enough for all of it.
- **iPhone:** Safari ignores a volume set by a page. There the track changes without a fade, pauses while a voice reads, and the volume is that of the phone.
- **Phone with the screen off:** reports say that an `<audio>` element plays on; changing tracks is not certain. Needs a try on a real Android phone and iPhone. Media Session gives the lock screen its title and buttons where the browser has it.
- Volume is kept in this browser, like the browser's voice. Leaving the chat fades the music out.

## Stages

0. **One gate.** The shared limits, pictures per place, and the clearer places and names. No music yet.
1. **Own tracks, by hand.** Sounds in galleries, the user's music, archives, the player, `/music`, modes `off` and `me`.
2. **The story chooses.** `meta.music`, card rules, the feeling of the reply, the tag and its line, mode `choose`.
3. **Made ahead.** Connection type `music` with NanoGPT and KoboldCpp, `Make a track`, the style texts.
4. **Made during a chat.** Mode `create` and its limits.
5. **More services.** ComfyUI, then OpenRouter after a real call.

Each stage is useful alone. Tracks cost money only from stage 3 on, and only with an online service.

## Left out

- Songs with lyrics, sound effects, a theme per character, playlists beside moods, streaming services such as Spotify or YouTube.
- Recognizing the mood of an uploaded track: the user tags it, also by file name.
- A second model that judges the mood: the reply's own signals are enough for flavor.

## Open decision

- Whether the app ships a small set of tracks, so that music works from the first click. Nine moods of two minutes are about 13 MB in the repository and every download. Until the user decides: none.
