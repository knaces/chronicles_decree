# Music

**Purpose.** Quiet music behind a chat that follows the mood of the story, from tracks the user or a card brings, or that a music model makes. It is the sound version of [backgrounds](backgrounds.md). The app ships no tracks. What comes next: [plan](../../docs/plans/mood-music.md).

## Tracks

- A track is a gallery asset with a sound type (`entity_media`, [images-media](images-media.md)): MP3, Ogg, FLAC, WAV or AAC, at most 20 MiB. Its name is the asset's note, taken from the file name.
- Three galleries hold tracks: that of a universe, the user's own music (kind `profile`, id `music`), and that of a chat (kind `chat`) for tracks made in it. Tracks and pictures of a universe are listed apart, and code that wants a picture never gets a track.
- **Mood** is the tag `mood:<name>`, **category** the tag `category:<name>`. A track may have several of each, and the names are free. Any other tag is for card rules. Categories are for the user's own music only.
- **Sound** (`seconds`, `loudness`, `ends`) is measured once by a browser, when the track is added in a list or else when it is first played, and kept with the track. It is no edit: the revision stays.

## Which tracks play

- **Who chooses** is `music.mode`: `off` (default: no music, no button, commands of rules ignored), `me` (the user), `choose` (the story, among tracks that exist), `create` (as `choose`, and new ones are made). The chat holds it, copied from the profile at creation.
- `music.categories` is which of the user's own tracks a chat plays; none means all. Copied the same way, changeable in the chat at any time. A universe's tracks always count.
- A request is a mood, or the id or tags of a track. The universe's tracks come first, then the chat's, then the user's own; the first group with a match wins and its matches take turns. When no track has all the words, the first word alone decides. Case, `_` and `-` do not count.
- `/music [turn=<id>] <mood>|<track id or tags>|none [new]` works in the composer, quick replies and regex rules ([actions](actions.md)). `none` is silence, `new` has a track of the mood made.
  - **By hand** it is a choice for the chat (`music.pick`: what and when). It switches music on when it is off, and holds until the story names the next mood. A mood no track has is an error.
  - **By a rule** it counts only under `choose` and `create`, and is kept by the reply in `meta.music`, per version: a swipe or a deleted turn goes back to the mood before. A mood no track has changes nothing.
- Under `choose` and `create`, a reply without a mark uses the feeling found for it ([expressions](expressions.md)) when a track has a mood of that name.
- **The AI learns of it only when asked to**, as with pictures. The shipped rule `music_tag` turns `<music>mood</music>` into `/music mood` and hides it. What makes the AI write the tag is either a card's own instruction or the shipped promptbook entry `Music trigger`, which the user attaches, or the entry `Music for the scene` of the shipped lorebook `Occasional instructions`. It lists the moods there are tracks for, under `create` also those that can be made (`music.moods`, [command-expressions](command-expressions.md)), names what plays, and sends nothing while the story does not choose or no track has a mood.
- `GET /chats/{id}/music` answers mode, categories, the tracks the chat may play, what it plays now with the ids that fit, the moods being made (`making`), and those asked for with too few tracks (`wanted`).

## Making a track

- **Connection type `music`:** NanoGPT (`/audio/speech` with a music model) and KoboldCpp (`/api/extra/music/prepare`, then `generate`). Options: `seconds`, `daily_max`, `during_chat`, `extra_params`. The profile's `music.connection_id` is copied into new chats.
- **Actions:** `music` on a chat, `music.generate` on a universe or, for the user's own music, on the profile-wide queue. All are job kind `music`, last in priority, in a side lane: no reply and no other work of the owner waits for them. The track is stored where it was asked for, with its prompt and model in `made`.
- **The prompt** is the mood, its sound text (`prompting.music.moods`), the words after the mood in the tag (`<music>tense, slow drums</music>`), the scenario's `music_style`, the profile's `prompting.music.style`, and "background music, instrumental". No model writes it. `POST /music/prompt` returns it for the user to change.
- **Guided:** the kind `music` writes several prompts from a wish in one text call. The user sees and changes them before anything is made.
- **For the story** (`create`), a committed reply that names a mood with too few tracks has one made when all of this holds; else the player offers the mood with "Make now":
  - The mood is in `prompting.music.moods`. A closed list keeps "uneasy" from becoming a track beside "tense".
  - Fewer than `music.per_mood` tracks have it, counting every track the chat may play, and none is being made.
  - `music.auto_max` in `music.auto_turns` and `music.auto_rest` have room ([limits](images-media.md)), and so have the connection's `daily_max` and the [media limit](media-limit.md).
  - Tracks may be made during a chat: `during_chat`, or without it any connection but a program at the same address as the one that writes the chat. Such a program does one thing at a time, so the next reply would wait for the whole track.
- What the user asks for by hand passes all limits but the media limit.
- **A track made in a chat** is deleted with it, and a branch gets its own copy. `POST /chats/{id}/music/{assetID}/keep` moves it to the user's own music, with categories and a new id; that chat goes on playing it whatever categories it plays.

## Playing

The client plays; the server only says which tracks fit.

- Two sound elements fade over in two seconds. The next track begins where the measured one gets quiet, not after its silent end.
- Loud tracks are turned down to an even level; quiet ones are never turned up.
- A voice that reads goes first: music drops to a quarter and comes back.
- One window plays. Where the browser wants a press before sound, any press starts it.
- Volume and pause belong to this browser. Muting all sound pauses the music; it goes on where it was.

## Archives

A universe exported as `.zip` leaves its tracks out unless `?music=1` asks for them, because tracks are often not the user's to share. They lie in `media/` with the pictures.

## Ownership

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

## Invariants

- Music never changes text or the cached part of a prompt, and never holds up a reply.
- A received card never makes a sound by itself.
- A sound never becomes an avatar, cover, or expression.
- No music service is called unless the user chose `create`, wrote `new`, or pressed a button that says so.
