# Character expressions

**Purpose.** Show a picture that fits the feeling of each reply, like the expression sprites of SillyTavern. The model names the feeling with a command that never shows in the text, or keywords in the reply do.

## Model

- **Pictures are gallery pictures.** One tagged `expression:<name>` (for example `expression:joy`) on a character sheet or universe card is a feeling that speaker can show. Names are free: letters, digits, `_`, `-`; case and spaces are normalized. Several pictures may share a name. There is no second picture store and no fixed list of feelings.
- **A reply stores the name, not the picture**, in `meta.expression` of the chat row. The picture is looked up when shown, so a changed gallery changes old turns too. The name belongs to one text: every variant keeps its own, an edit or a continuation keeps it, and branches and exports carry it.
- **Speakers:** the character sheet of the party member that wrote the row, else the universe card. A member without a sheet, and the user, have none.
- `GET /chats/{id}/expressions` lists the speakers (`member_id` empty for the card) with `pictures: [{name, media_id}]` in gallery order, as `chosen` the pictures that replies show by id, and `random` from the setting.

## Choosing

| `expressions.mode` | Who chooses |
|---|---|
| `auto` (default) | the model; keywords when it named nothing usable |
| `model` | the model |
| `keywords` | keywords |
| `off` | nobody; only the command by hand |

The mode belongs to the chat, copied from the profile when it is made ([creation defaults](configuration.md#creation-defaults)).

- **Model:** while a speaker of the call has pictures, `prompting.scene.expression_writer` is added to the volatile tail after the action writer, with `{{expressions}}` listing what each speaker of this call can show. It is never part of the cached prefix. The model answers `<expression>name</expression>`, a registered action tag ([actions.md](actions.md)) that runs `/expression name` on the reply after its commit.
- **Keywords:** `expressions.keywords` is a list of `{name, words}` in the profile. The feeling whose words occur most often in the reply wins, the later one on a tie. A name is a keyword of itself, `laugh*` matches the start of a word, and only feelings the speaker has pictures for are considered.
- **Command:** `/expression [turn=<id>] <name>|<picture id or tags>|none` in the composer (newest reply by default), in a response regex rule, or from the model. A rule can therefore map any pattern to a feeling. Text that is no feeling of the speaker is searched for as in `picture()` ([command-expressions](command-expressions.md#finding-a-picture)), first among the speaker's own pictures, then the card's, and the reply stores the id of the picture found. A rule whose search finds nothing (`/expression {{= picture("...") }}`) changes nothing.
- A reply with no feeling chosen has no `meta.expression`; the display shows the speaker's picture for `neutral`, and without one keeps the speaker's last feeling.
- **Several pictures of one feeling:** `expressions.several` in the profile shows the `first` in gallery order (default) or a `random` one. The random pick follows from the reply and its version, so it stays the same without being stored.

## Events

The reply's `commit` event goes out before its commands run. When a feeling or [choices](choices.md) were set, a second `commit` event without a stage carries the same row with the new `meta`; rows are upserts by id. A change by command answers `row_change` with `{row_id, expression}`.

## Ownership

| Concern | Owner |
|---|---|
| Names, detection, speakers, the command | `internal/expression` |
| `meta.expression` and its variants | `internal/chat` (`marks.go`) |
| Pictures and tags | `internal/media` |
| Tag, hiding, command order | `internal/commands` |
| Settings and prompt data | `internal/space` (`expression_hooks.go`) |

## Invariants

- The tag never reaches the client or the stored text, also when the model leaves it open (the rest of that line is dropped) or the reply is stopped inside it.
- A chat without expression pictures costs nothing: no prompt text and no change to a row.
- An expression never changes text, prompts, summaries, or the prompt cache.

## Failure modes

- A name the speaker has no picture for: typed error on the job, the reply stays; keywords then decide in `auto`.
- A suppressed reply (no row) has nothing to set: the command fails, earlier replies stay as they are.

## Future hooks

- Expressions for the user's persona; a card whose narrator voices several cast members could name the character in the tag.
