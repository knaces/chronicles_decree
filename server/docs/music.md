# Music

**Purpose.** Quiet music behind a chat that follows the mood of the story, from tracks the user or a card brings. It is the sound version of [backgrounds](backgrounds.md). The app ships no tracks. What comes next: [plan](../../docs/plans/mood-music.md).

## Tracks

- A track is a gallery asset with a sound type (`entity_media`, [images-media](images-media.md)): MP3, Ogg, FLAC, WAV or AAC, at most 20 MiB. Its name is the asset's note, taken from the file name.
- Two galleries hold tracks: that of a universe, and the user's own music (kind `profile`, id `music`). Tracks and pictures of a universe are listed apart, and code that wants a picture never gets a track.
- **Mood** is the tag `mood:<name>`, **category** the tag `category:<name>`. A track may have several of each, and the names are free. Any other tag is for card rules. Categories are for the user's own music only.
- **Sound** (`seconds`, `loudness`, `ends`) is measured once by a browser and kept with the track. It is no edit: the revision stays.

## Which tracks play

- **Who chooses** is `music.mode`: `off` (default: no music, no button, commands of rules ignored), `me` (the user), `choose` (the story, among tracks that exist). The chat holds it, copied from the profile at creation.
- `music.categories` is which of the user's own tracks a chat plays; none means all. Copied the same way, changeable in the chat at any time. A universe's tracks always count.
- A request is a mood, or the id or tags of a track. The universe's tracks come first, then the user's own; the first group with a match wins and its matches take turns. When no track has all the words, the first word alone decides. Case, `_` and `-` do not count.
- `/music [turn=<id>] <mood>|<track id or tags>|none` works in the composer, quick replies and regex rules ([actions](actions.md)). `none` is silence.
  - **By hand** it is a choice for the chat (`music.pick`: what and when). It switches music on when it is off, and holds until the story names the next mood. A mood no track has is an error.
  - **By a rule** it counts only under `choose`, and is kept by the reply in `meta.music`, per version: a swipe or a deleted turn goes back to the mood before. A mood no track has changes nothing.
- Under `choose`, a reply without a mark uses the feeling found for it ([expressions](expressions.md)) when a track has a mood of that name.
- **The AI learns of it only when asked to**, as with pictures. The shipped rule `music_tag` turns `<music>mood</music>` into `/music mood` and hides it. What makes the AI write the tag is either a card's own instruction or the shipped promptbook entry `Music trigger`, which the user attaches. It lists the moods there are tracks for (`music.moods`, [command-expressions](command-expressions.md)), names what plays, and sends nothing while the story does not choose or no track has a mood.
- `GET /chats/{id}/music` answers mode, categories, the tracks the chat may play, and what it plays now with the ids that fit.

## Playing

The client plays; the server only says which tracks fit.

- Two sound elements fade over in two seconds. The next track begins where the measured one gets quiet, not after its silent end.
- Loud tracks are turned down to an even level; quiet ones are never turned up.
- A voice that reads goes first: music drops to a quarter and comes back.
- One window plays. Where the browser wants a press before sound, any press starts it.
- Volume and pause belong to this browser.

## Archives

A universe exported as `.zip` leaves its tracks out unless `?music=1` asks for them, because tracks are often not the user's to share. They lie in `media/` with the pictures.

## Ownership

| Concern | Owner |
|---|---|
| Files, tags, order, sound figures | `internal/media` (`track.go`) |
| What fits, what plays now, the moods to choose from, `/music` | `internal/music` |
| Parsing | `internal/commands` (`music.go`) |
| `meta.music` and its versions | `internal/chat` (`marks.go`) |
| Playing, fading, measuring | UI (`stores/music.ts`, `shared/music.ts`) |

## Invariants

- Music never changes text or the cached part of a prompt, and never holds up a reply.
- A received card never makes a sound by itself.
- A sound never becomes an avatar, cover, or expression.
