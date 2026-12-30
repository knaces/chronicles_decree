# Expressions in commands and instructions

**Purpose.** Give commands arithmetic, comparison, and conditions, so a rule or quick reply can say "take the damage off the hit points" or "only if the door is open". It is an expression language, not a script: imported cards can carry commands, so there are no loops, no assignments, and no way to reach files, the network, or settings. Changes are made only by the commands themselves. The same expressions put stored state into the instructions that follow the history.

## Where

- **`{{= expression }}`** in the arguments of any command stands for its result: `/store demo.stats stats hero set {{= with(stats.hero, "hp", stats.hero.hp - 5) }}`.
- **`/if <condition> :: /<command> [:: /<other command>]`** runs the first or the second command. The second may be another `/if`; at most 32 in one command. With neither, the result says "condition not met".
- **`/<command> ;; /<command>`** runs up to 32 commands in order. Each sees what the ones before it changed, all belong to the same message, and the first error ends the chain. After an `/if`, the chain belongs to the branch it stands in, so a command that must always run comes before the `/if`.
- `::` and `;;` between commands stand between spaces and before a `/`; anywhere else they are plain text.
- **`/calc <expression>`** shows a result, in the composer only.
- Expressions work wherever commands run: composer, quick replies, response regex rules, and command tags. They are evaluated when the command runs, after the reply is stored, so a later command of the same reply sees what an earlier one changed.

## In instructions

- `{{= expression }}` works in the text placed after the history: post instructions of cards and scenarios, promptbook entries with `post` placement, and transient lore. Example: `{{= stats.hero.hp < 5 ? "The hero can barely stand." : "" }}`.
- It is computed for every call and never cached, so a changed record costs no prefix. In cached text (instructions, constant lore, examples) it is sent as written and the context preview warns.
- `reply.choices` is the list of [choices](choices.md) offered since the user last wrote, unless the card has a namespace called `reply`.
- `music.moods` is the list of moods the story may choose [music](music.md) from, empty while it may not, and `music.now` what plays, unless the card has a namespace called `music`.
- `random` and `roll` are not available: the same state gives the same prompt.
- A failing expression is left out and named in the preview's warnings; the reply is not stopped.

## Values

- Numbers, `"text"` or `'text'`, `true`, `false`, `null`.
- **Extension records** of the chat ([extensions.md](extensions.md)): `namespace.entry.field` for the active card, or `store["ext_uid"].namespace.entry.field`. Names with spaces or signs go in brackets: `stats["old man"].hp`; lists count from 0. Anything missing is `null`. Records are also where a rule keeps its own variables.
- **Captures** of a response regex rule: `$1`, `$name`. Inside an expression a capture is a value (a number when it reads as one, else a text, `null` when the group matched nothing), with or without quotes around it.
- Macros such as `{{user}}` are filled in as plain text before the command runs; put them in quotes.

## Operators and functions

| Kind | Available |
|---|---|
| Arithmetic | `+ - * / %`; `+` joins when a side is a text |
| Comparison | `== != < <= > >=`; a text that reads as a number equals that number |
| Logic | `&& \|\| !`, `condition ? a : b`; null, false, 0, and empty count as false |
| Numbers | `abs floor ceil round(n, digits) min max clamp(n, low, high) number` |
| Texts and lists | `len lower upper trim contains(where, what)` (ignores case in texts), `join(list)` with `, ` or `join(list, "; ")` between the items |
| Values | `default(value, fallback)`, `with(object, name, value, ...)` (a changed copy), `json(value)` |
| Pictures | `picture(tags)`, `picture(tags, "random")`, `picture(tags, 2)`, `pictures(tags)`, `tags(search, kind)`: see below |
| Chance | `random(from, to)`, `roll("2d6+1")` |

A text result goes into the command as it is; use `json()` where the command expects JSON.

## Finding a picture

`picture("mara, angry, winter")` is the picture that has every word, or `null`. Words stand between commas, or come as a list. A word is a tag, the picture's id, or a character's name (or one word of it) for a picture from that character's gallery. Case, `_` and the mark `expression:` make no difference, and an id comes before a tag that reads the same.

- Where: the galleries of the universe card, the characters in the party, the card's other characters, and the pictures made in this chat, in that order. The word `chat` looks only at the last.
- Which: the first in gallery order, `"random"`, or a position counted from 0. `pictures(...)` is the list of all.
- The result is the text to store: the picture's id, with the name before it for a character's picture (`Mara, angry-2`) and `chat` before one made in the chat (`chat, tavern-1`). A random pick is made once, when the command runs, so it goes back with the reply like any value.
- `tags("mara")` is the list of tags those pictures have, each once, without the words searched for; `tags()` lists all. A kind keeps only the tags with that mark: `tags("mara", "expression")` are Mara's feelings. The marker `generated` is left out.
- `/if picture("tavern") :: ...` asks whether there is one, and `default(picture("tavern, night"), picture("tavern"))` tries a second search.

**Telling the model.** Models get no tags by themselves. A card that wants a choice from what is really there puts a list in a post instruction, which is filled in for every reply and stands after the cached part of the prompt:

    Mara is one of: {{= default(join(tags("Mara")), "calm, angry, afraid") }}.
    Her pictures: {{= join(pictures("Mara"), "; ") }}.

An instruction of a character itself can write `tags("{{self}}")`. An instruction before the story cannot hold expressions, since it is cached.

## Example

A rule that finds `(\d+) damage` in a reply, with this command, lowers the hit points and stops at 0:

    /if stats.hero.hp > 0 :: /store demo.stats stats hero set {{= with(stats.hero, "hp", max(0, stats.hero.hp - $1)) }}

With `"min": 0` on the field, `/store demo.stats stats hero add {"hp": -$1}` does the same ([extensions.md](extensions.md)). Experience and a level:

    /stat hero add {"xp": $1} ;; /if stats.hero.xp >= 100 :: /stat hero add {"xp": -100, "level": 1, "hp": "++5"}

## Ownership

| Concern | Owner |
|---|---|
| Language, limits, command template syntax | `internal/script` |
| `/if`, `/calc`, when arguments are evaluated | `internal/commands` (`script.go`) |
| Record values | `internal/extensions` (`StoreValues`, `ReadSnapshot`) |
| Pictures and their tags | `internal/pictures` (`script.go`) |
| Expressions in instructions | `internal/scroll` (`state.go`) |
| Captures as values | `internal/regex` (`commandText`) |

## Invariants

- One pass: a result is never evaluated again and never becomes a command name or another command.
- Text written by the model cannot change an expression, start one, or add a command or a branch.
- A computed value meets the same schema, size, and permission checks as a typed one.
- Cost is bounded: 4096 bytes per expression, 64 levels, 64 KiB per text, 1 MiB per command.

## Failure modes

- A wrong expression, a division by zero, or arithmetic on `null` is a validation error that names the problem; the command does not run and the reply stays. Use `default(value, 0)` for records that may be missing.
- Reading a record and writing it back are two steps. Commands of one reply run in order; a write from another window in between is lost unless the command passes `--rev`.

## Future hooks

- More names to read, such as the turn number or the present party members.
