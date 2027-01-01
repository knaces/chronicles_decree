# Mood music

**Purpose.** Quiet music behind a chat that follows the mood of the story. It is the sound version of [backgrounds (ddecr_media.29)](../../.chronicles_code/designs/ddecr_media.md): the user presets tracks, and a permission says whether the AI may choose among them, may also have new ones made, or neither. Stages 0 to 4 are built; how tracks are kept, found, made and played is in [music (ddecr_media.38)](../../.chronicles_code/designs/ddecr_media.md).

**Rule: side work never holds up the story.** Music takes the path of pictures: the model writes a command and goes on, the reply is committed, the work runs as a job of its own, and the result shows up when it is there. No tool call, no waiting for a result ([actions (ddecr_chat.34)](../../.chronicles_code/designs/ddecr_chat.md)).

## What the user sees

| Place | What is there |
|---|---|
| Chat | A note button in the composer's control row while music is on (in its menu when narrow). It opens the player: track and mood, back, pause, skip, volume, a list of moods to pick from, and who chooses. While music is off, the composer's menu has `Music` to switch it on for this chat. |
| Universe editor, Gallery | A `Music` section under the pictures: upload, play, name, moods, tags, id, order. `Make tracks` with prompts to read and change. |
| Library | `Music`: the user's own tracks for every chat, in the same list component, sorted into categories of the user's own. `Make tracks`, as on a universe, with categories. |
| Settings > New chats, and Chat settings (the Speech tab becomes `Sound`) | One closed group `Music`: who chooses, the connection, and the limits of generated tracks. |
| Settings > Prompts | The list of moods and the general sound of generated tracks. |
| Connections | The type `music`, and its place under Defaults. |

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
- **Which tracks count**, in this order: the universe's own; those made in this chat; the user's own, in the categories the chat plays. The first group with a track of the mood wins. Several tracks of one mood take turns.
- **Categories** (the user): names of the user's own in their music, such as Fantasy or Horror. A chat chooses which it plays from; the profile says what new chats start with.
- **A track generated in a chat belongs to that chat** first. One action, `Add to my music`, puts it into the user's music with a category; `Keep on the card` copies it to the universe, as Save to gallery does. A card never changes by itself. When a chat is deleted its own tracks go the way of its pictures, and the question before deleting says so.
- **Archives:** in `media/` of the `.zip`, with the pictures. The export asks `With music` separately and off, because a user's own tracks are often not theirs to share.

## Choosing

- **Command:** `/music [turn=<id>] <mood>|<track id or tags>|none [new]` in the composer, quick replies and regex rules. `none` is silence until the next mood. `new` makes a track.
- **The reply keeps the mood, not the track**, in `meta.music`, per version, as `meta.expression` does. A swipe or a deleted turn goes back to the mood before. The player picks the track, so a new track needs no change to a row.
- **Sources** in `choose` and `create`, first one wins: a card's rule with `/music`; the `<music>` tag of the reply; the feeling already chosen for the reply, if a track has a mood of that name. The last costs nothing and needs no word list of its own.
- The same mood again changes nothing: the track goes on. A mood without a track also changes nothing.
- Under `off` and `me`, rules and tags are ignored; the tag is still stripped.

## How the AI learns of it

**As with pictures, nothing is told by itself.** The shipped response rule turns `<music>mood</music>` into `/music mood` and hides it, as `image_tag` does for `<image>`. The model uses the tag only when something asks for it:

- a card brings its own optional rules or instructions,
- the user adds the shipped promptbook entry `Music trigger`, next to `Image trigger`, or
- an entry that asks for it now and then joins the shipped lorebook `Occasional instructions`, beside its picture entry; not written yet (see [defaults-seed (ddecr_storage.19)](../../.chronicles_code/designs/ddecr_storage.md)).

The entry holds the instruction and the list of moods, filled in when it is sent: those that have tracks and, in `create`, the profile's moods (`prompting.music.moods`, each a name and a sound text, shipped: calm, cheerful, romantic, sad, mysterious, tense, dark, battle, triumphant). About 60 tokens, only in chats that have it. In `create` the tag may add a few words about the sound: `<music>tense, slow drums</music>`. A name outside the list makes nothing. A closed list is the first guard against near-duplicates: "tense", "uneasy" and "nervous" cannot become three tracks.

## Making a track

- **Ahead:** `Make a track` on the universe or in the user's music: mood, text to edit, length. Stored where it was made.
- **Guided add** in the user's music (the user): say what is wanted, pick moods, categories and how many. Each track's prompt is shown and can be edited. The tracks are made one after the other in the background; each is heard, then kept or thrown away. It reuses the guided dialog and the prompt dialog of pictures.
- **During a chat:** `create`, `/music <mood> new`, or `Make another` in the player. The chat keeps playing what it has; the track joins its mood and plays when the current one ends, if the mood is still that, or the next time it comes up.
- **No model writes the prompt.** It is put together from the sound text of the mood, the words from the tag, the scenario's `music_style`, the profile's `prompting.music.style`, and "background music, instrumental". A picture needs a written scene; a mood does not, and this saves a call.
- **Job:** kind `music`, below pictures in priority (text > tts > image > music), in a lane beside the chat's actions like speech. No table of its own: the job holds the state, the finished track is a gallery asset, and `made` records prompt, model, length, universe, chat and reply. The usage list gets the call with its `audio_seconds`.

### One gate for pictures and music

Pictures already have every limit but one. The rule is `internal/autolimit`; pictures and music only say what they ask for and what was made before. What is asked for by hand never passes through it.

| Limit | Pictures today | Music | Default |
|---|---|---|---|
| How many of one name | `image.scenes_per_place` | Tracks per mood: with that many for this universe, a request plays one of them. Higher gives variety, one more each time the mood comes back. | 1; empty = no limit |
| Turns between two | `image.auto_rest`, shown as "Rest in turns" | the same | 0 |
| At most x in y turns | `image.auto_max`, `image.auto_turns` | the same | no limit |
| Each speaker alone | `image.auto_per_speaker` | not used: music belongs to the story | - |
| At the same time | Requests at once of the connection or API | the same field, shown in the form of this type | 1; empty = any |
| In a day | `daily_max` of the connection | the same; `image_day` becomes a count per connection of any type | no limit |
| Space of the profile | `media.Store`: `Room` before the paid call, then `WriteAdmitted` | the same | no limit |
| The same one is already being made | dropped, for places | dropped, for moods | always |

- **The only new limit is "how many of one name".** Backgrounds have it as [views of a place (ddecr_media.29)](../../.chronicles_code/designs/ddecr_media.md). Pictures of a moment (`<image>`, every Nth reply) have no name to count by, so it does not apply to them.
- **Without room** is the one difference: a picture waits, since it shows where the story is; a request for music is dropped, since the mood comes back. The gate answers "no room" and the asker decides.
- The settings stay separate values (`image.*`, `music.*`), because a track and a picture differ in price and use. Both hold the same block of fields, and one form component draws it. The picture settings stay where they are.

## Connection type `music`

A type of its own, as `tts` is: the model lists, the test and the default role differ from speech, and a voice makes no sense for it. Fields: model, length in seconds (60), requests at once, daily maximum, other options (JSON).

Read on 2026-12-30. NanoGPT was then tried through the app: ACE-Step v1.5 Turbo made 30 seconds of MP3 in 5 to 10 seconds ($0.003), Stable Audio 3 small 20 seconds in 5 ($0.024). `duration` sets the length; ACE-Step Turbo makes 30 seconds when asked for 10. In a chat the model wrote the tag itself, the track played 5 seconds after the reply, and the next reply did not wait.

| Service | Request | Length | Price of 2 minutes | State |
|---|---|---|---|---|
| NanoGPT | `POST /audio/speech` `{model, input, duration}`, sound bytes back: the call `tts` already makes. Music models are those with `output_modalities: ["music"]` in `/audio-models?detailed=true`. | By model, most up to 5 minutes, set by `duration`. | ACE-Step 1.5 Turbo $0.012, Stable Audio 3 Medium $0.04, Lyria 3 Pro $0.08, Lyria 4 $0.11, ElevenLabs $1.20 to $1.50 | First |
| KoboldCpp 1.109+ | `POST /api/extra/music/prepare` with `caption, lyrics, instrumental, duration`, then its answer to `/generate` with `use_mp3`. `/api/extra/version` says `music`. | 10 seconds to 7 minutes | Own computer | First |
| ComfyUI | Built-in steps for ACE-Step 1.5 (`EmptyAceStep1.5LatentAudio` has the seconds) or the user's own workflow, through the code of [picture programs (ddecr_media.16)](../../.chronicles_code/designs/ddecr_media.md). Reading sound from its results is new. | as above | Own computer | Later |
| OpenRouter | Lyria only, through streamed chat completions with `modalities: ["text", "audio"]`. The documentation names PCM16 for streams, other programs report MP3 for Lyria. Needs one real call first; raw PCM would need an encoder. | 30 seconds, or 45 seconds to 5 minutes | $0.08 to $0.10 | Later |

### Is it too slow for roleplay?

Too slow to wait for. Online it runs beside the story; on the program that also writes the chat it does not.

Measured on 2026-12-30 with KoboldCpp 1.127.1 on an RTX 4060 Laptop (8 GB), chat, picture, voice and music models loaded: ACE-Step 1.5 SFT-Turbo Q8 with the 1.7B planner and Music Low VRAM on (read from the saved settings file; the program's interface only says `acestep`):

| What | Result |
|---|---|
| Making a track | 0.8 to 0.9 seconds per second of music: 30 seconds in 24, 60 in 49 to 55 (one took 76), 120 in 101 |
| Planning (`/prepare`) | 45 seconds the first time, then 4 to 6 |
| A chat reply sent meanwhile | waits for the whole track: 97 seconds instead of 0.6. Between planning and making it could go first. |
| Stopping a track | `/api/extra/abort` says yes, but the track runs to its end |
| Graphics memory | 2.3 to 2.7 GB at rest, 5.8 GB at the peak, 7.7 GB when the planner loads. It fits, because KoboldCpp keeps the models outside until they are used. The chat is as fast afterwards. |
| Longest track | 7 minutes by KoboldCpp's code; not tried, it would block the chat for about 6 minutes |

The figures others give are far better: 10 to 18 seconds for 2 minutes on such a card ([makers' estimate](https://github.com/ace-step/ACE-Step-1.5/blob/main/docs/en/ace_step_musicians_guide.md)). KoboldCpp's own figure with Low VRAM is close to ours (11 seconds for 10, on an RTX 3090), and without it the peak is 11 GB there, too much for 8. Plan with the measured ones. With lighter files (planner 0.6B and Q8 embeddings, same music model; tried while the computer was also busy) a track of 60 seconds took 50 to 58 seconds, planning 2 to 4, and the peak was 5.7 GB: less memory, no less time. The small planner chose odd tempos (158 beats per minute for calm, against 120), so a mood's text should name its tempo. The user heard no difference in quality between the two planners and wants no fixed recommendation, since models change: the guide names what matters, and the [online file (ddecr_access.39)](../../.chronicles_code/designs/ddecr_access.md) says what was tried. Online services take typically 30 seconds to 3 minutes ([OpenClaw](https://docs.openclaw.ai/tools/music-generation)), without holding up the chat; not measured here.

So, by the rule at the top:

- **`Make tracks during a chat`** is a switch of the music connection: off by default when it has the same address as the connection that writes the chat, on otherwise. A faster computer can switch it on. Its tooltip says in plain words what it costs: "Replies wait while a track is made. On a laptop RTX 4060 with 8 GB that was about 50 seconds for one minute of music."
- **Off:** the player offers the mood the AI asked for, and `Make now` makes it. Nothing waits for the chats to be closed: the server cannot tell a pause from the end of a session, and a track for a chat nobody has open is made for nobody.
- Later: the time, learned from finished jobs, shown before a track is made. Cancel drops the result; the program still finishes it.
- The same lock holds up a chat while KoboldCpp makes a picture. Worth the same treatment when the shared gate is built.

### What the tracks are like

Thirteen tracks of 60 seconds, one per mood and some variants. KoboldCpp's speech recognition heard no words in any of them.

- **Prompt that works:** mood words, two or three instruments, tempo, then "background music, instrumental", with `lyrics: "[Instrumental]"` and `instrumental: true`. So each mood in the list has a short sound text (`tense` = "low strings, slow drums, pulsing bass"), editable with the list.
- **They are pieces with an ending, not loops.** All fade out: some in the last 10 seconds, some from the middle on, and the last seconds are silent. Three planned ones held their level at least as long as the same prompt without planning, so planning is used.
- **Loudness differs** by up to about 8 dB between tracks, silent ends left out.

## Playing

- **Two `<audio>` elements** that fade into each other over about two seconds. No service promises a seamless loop and MP3 adds silence at its ends; the fade hides both. Web Audio could loop exactly, but holds the whole decoded track in memory and is reported to stop when a phone locks.
- **Level and end of a track** are measured once in the browser when it is added or first played, and kept with the track: all play equally loud, and the next one fades in where this one gets quiet instead of after its silent end.
- **Reading aloud** goes first: music drops to a quarter of its volume while a voice plays, and comes back. Music is not a speaker in `stores/sound.ts`; it listens to it.
- **First sound needs a click.** Browsers block sound before the page was used, also after a reload. The button then shows that a press is needed, as reading aloud does.
- **One window plays.** The one where it was started; others show the state and can take over. `BroadcastChannel` carries it, because Web Locks need HTTPS.
- **Plain HTTP** is enough for all of it.
- **iPhone:** Safari ignores a volume set by a page. There the track changes without a fade, pauses while a voice reads, and the volume is that of the phone.
- **Phone with the screen off:** reports say that an `<audio>` element plays on; changing tracks is not certain. Needs a try on a real Android phone and iPhone. Media Session gives the lock screen its title and buttons where the browser has it.
- Volume is kept in this browser, like the browser's voice. Leaving the chat fades the music out.

## Stages

0. **One gate.** The shared limits, and pictures per place. Built.
1. **Own tracks, by hand.** Sounds in galleries, the user's music, archives, the player, `/music`, modes `off` and `me`. Built.
2. **The story chooses.** `meta.music`, card rules, the feeling of the reply, the tag and its promptbook entry, mode `choose`. Built.
3. **Made ahead.** Connection type `music` with NanoGPT and KoboldCpp as equals (online is the way most people without a strong card will take), `Make a track`, `Guided add`, the style texts. Built, and tried with both.
4. **Made during a chat.** Mode `create` and its limits, `Add to my music`. Built.
5. **More services.** ComfyUI, then OpenRouter after a real call.

Each stage is useful alone. Tracks cost money only from stage 3 on, and only with an online service.

## Left out

- Songs with lyrics, sound effects, a theme per character, playlists beside moods, streaming services such as Spotify or YouTube.
- Recognizing the mood of an uploaded track: the user tags it, also by file name.
- A second model that judges the mood: the reply's own signals are enough for flavor.

## No music in the app itself

- The app ships no tracks, and the shipped universes stay without: taste in music is highly subjective (the user), and those cards are too general for one sound to fit.
- **For testing:** a folder of freely licensed tracks with mood tags on the developer's computer, with source, author and license of each; tracks made while testing go there too. No music in this repository, whose history keeps every file. Automatic tests that need sound make a short tone.
- **Music comes with a defined universe:** one with a clear setting, made together with its pictures and tracks and shared as one `.zip`. The first is also the worked example for this feature, as [universe-pictures](../../server/docs/card-pictures.md#worked-example-pictures) is for pictures. Whether it is shipped or only offered, for example in the card repository, is decided when it exists.
