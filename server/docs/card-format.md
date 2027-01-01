# Card files

**Purpose.** Reference for writing or reading a card by hand. The commented files explain every field; the plain ones are the same cards, ready for the library's import.

| Card | Commented | Ready to import |
|---|---|---|
| Character | [character.jsonc](../defaults/character.jsonc) | [example-character.json](../../docs/generated/example-character.json) |
| Universe | [universe.jsonc](../defaults/universe.jsonc) | [example-universe.json](../../docs/generated/example-universe.json) |

- The commented files ship with the app, loose in its `defaults` folder. The app never loads them: it reads cards only from `defaults/characters` and `defaults/universes`.
- Import takes these files as they are, `.json` or `.jsonc`: `//` and `/* */` comments, a comma after the last item, and text between `<<<` and `>>>`. The plain copies are generated (`scripts/docs.ps1`).
- Text between `<<<` and `>>>` is taken literally, over any number of lines, with no escapes. It ends at the first `>>>`, so text that ends in `>` or contains `>>>` needs normal quotes. Inside quotes the marks mean nothing.
- In plain JSON nothing changes: it is read exactly as before.
- In the app, the Advanced tab of the character and universe editors shows the same `data` as JSON. Regex rules have a form on the Regex tab, and storage on Stored data: tables, fields, starting entries and displays with a preview. Schemas, short commands and the prompt order of storage are JSON only.

## What each card can define

| | Character | Universe |
|---|---|---|
| Text and lore for the model | yes | yes |
| Instructions, regex rules, storage, short commands | yes | yes |
| Whole characters that come with it | no | yes |

- A card defines its storage and starting values; each chat keeps its own. Those of a universe are shared by the whole party, those of a character are its own ([character-parts (ddecr_party.22)](../../.chronicles_code/designs/ddecr_party.md)).
- A character in `data.characters` is a full character sheet plus a `key`, which stays the same when it is renamed. It does nothing until it joins a chat's party, which copies it into the library.
- `characters_default_on` and `lorebook_default_off` set what a new chat starts with; the chat can choose otherwise.
- `appearance` of a character holds only what a picture can show. It also goes into every picture the character is in. More: [images-media (ddecr_media.1)](../../.chronicles_code/designs/ddecr_media.md).
- `appearance` and `personality` join the story with `description`, as one entry under its triggers, so do not repeat them there. More: [prompting-lore (ddecr_prompting.39)](../../.chronicles_code/designs/ddecr_prompting.md).
- Pictures of the card and its characters travel beside it in a `.zip` ([card-pictures](card-pictures.md)), not in a JSON file.
- Rules and storage in detail: [extensions](extensions.md), [actions (ddecr_chat.34)](../../.chronicles_code/designs/ddecr_chat.md), [command expressions (ddecr_chat.46)](../../.chronicles_code/designs/ddecr_chat.md).

## Regex replacements

A response rule runs when a reply comes in, before it is saved. Its replacement decides what stays in the saved text, on the page, and in later prompts.

Every rule (`request`, `response`, `display`) may say `"enabled": false`: it is kept but never runs, and what it stored before stays. A rule with an `id` can also be switched off for one chat, in Chat settings > Regex.

| In `replace` or `command` | Stands for |
|---|---|
| empty | nothing: the match is left out |
| `$0`, `$&`, or `{{match}}` | the whole match |
| `$1`, `$2`, `$name` | a capture group; `${1}0` when a digit follows |
| `$$` | a dollar sign |

This is the same in request, response, and display rules. A rule sees what the rules before it left, so one that removes a block comes after those that read it.

## Storage commands

| Command | Effect |
|---|---|
| `/db ext <ext_uid> <namespace> <entry> get` | show one value |
| `/db ext <ext_uid> <namespace> <entry> set <json>` | store any JSON value: number, text, list, object |
| `/db ext <ext_uid> <namespace> <entry> update <json>` | replace only the given fields, at any depth |
| `/db ext <ext_uid> <namespace> <entry> add <json>` | sum numbers, add or remove list items; see below |
| `/db ext <ext_uid> <namespace> <entry> delete` | remove the entry |
| `/item <entry> get\|set\|update\|add\|delete` | the same through a command the card declares |

- An entry name with spaces goes in quotes: `/item "healing potion" get`. In a rule, `{{= json("$2") }}` quotes a capture safely.
- Several commands run in order with ` ;; /` between them, and `/if` asks first ([ddecr_chat.46](../../.chronicles_code/designs/ddecr_chat.md)).

| `add` with | Stored | Result |
|---|---|---|
| `{"hp": -4}`, `{"hp": "+4"}` | a number | the sum, within the field's `min` and `max` |
| `{"hp": "++5"}`, `{"hp": "--5"}` | a number whose `max` names a field | that field, so the most `hp` can be, changes |
| `{"items": "+ sword"}` | a list | one more; the second one makes `sword x2` |
| `{"items": ["- sword x2", "+ rope (3)"]}` | a list | two swords fewer, three ropes more |

A field's `default` is what a new entry starts with. A removal that fits no item, or several different ones, changes nothing.

## Narrator and party

Every instruction of a universe, a character and the promptbook has a `scope`: who gets it and in which style of chat. Leave it out for what suits everyone: the world, its rules, its tone, how people behave. "Magic costs blood" is for all; "you tell the story and play everyone" is an instruction of its own for the narrator.

| Word in `scope` | Means |
|---|---|
| `user` | the narrator's reply to the user |
| `universe` | the narrator reacting to the party, or taking the world's turn in a free-form party |
| `narrator` | both of these; it is saved as `user`, `universe` |
| `party` | party members |
| `narrative`, `free-form` | only chats of this style; neither or both is any |

`["narrator", "narrative"]` is the usual one for "play everyone": in a free-form party the world takes its turn without it, because the members speak for themselves. Without `narrative` the instruction also goes along with the world's turn there. An unknown word is refused. A scenario has no scope: it describes the situation, and everyone in it needs that.

 `world_turn` is what the universe is asked for when it takes a turn between the members. The tags "Narrative" and "Free-form party" say what a card is made for ([ddecr_party.15](../../.chronicles_code/designs/ddecr_party.md)); they are a recommendation, and nothing is blocked. The New chat window can start with the style a card is tagged for ([ddecr_party.9](../../.chronicles_code/designs/ddecr_party.md)).

## Displays

`displays` lists what the State panel shows, in order; without it the panel shows everything. The person can reorder the displays and open each in its own window; the order is remembered by display `name`, so renaming one puts it back in the card's place. Each names a namespace (`data`) and may set `label`, `show` (`false`: closed until opened), `view` (`cards` or `table`), `fields`, and `actions`. A number with a `max` gets a bar. Every value can be edited there. With `layout` the card draws the entries itself, in a few HTML tags ([ddecr_library.19](../../.chronicles_code/designs/ddecr_library.md)).

## Worked example: an inventory

1. A post instruction asks the model for tags such as `[+2 healing potion]`.
2. The rule `item gained` finds the tag, removes it from the text, and runs `/item "healing potion" add {"qty": 2}`.
3. The next prompt lists the values near its end, and the State panel shows them.

## Worked example: pictures

[card-pictures.md](card-pictures.md) shows a card that puts pictures into its stored values.

## Worked example: two characters

[character-condition.jsonc](../defaults/character-condition.jsonc) has two characters with the same instruction, rules and storage. Each keeps a mood and stamina of its own, with a call for each or one for both. Import the file, add both to a party, and copy the parts to a character of your own.

## Worked example: RP stats

[universe-rp-stats.jsonc](../defaults/universe-rp-stats.jsonc) can be imported and played. A post instruction sends the stored values and asks for a `<stats>` block with only what changed, such as `Mira | hp -4`, `Mira | + iron sword`, or `Mira | status: bleeding`. Rules add it up, remove the block, and raise the level at 100 experience; the State panel shows the result. A line that does not fit is dropped and the old value stays.

The shipped TTRPG universe works the same way without energy and place, and adds a party: `Mira | joins`, `Mira | leaves`, and `Mira | gone`, which removes the person (`TestTTRPGUniverse`).

## What undoes itself

| Change to a reply | Stored values |
|---|---|
| Another version is chosen, or the reply is regenerated | those of the version that shows; a new one starts from the message before |
| The newest messages are deleted | go back to the newest message that is left |
| An older message is deleted | stay as they are |
| The text is edited | stay; tags added in an edit are not read |
| You changed a value yourself | it belongs to the newest message, like a change by that reply |

## Ownership

| Concern | Owner |
|---|---|
| Field shapes | `internal/character/types.go`, `internal/universe/types.go`, `internal/regex/schema.go`, `internal/extensions/types.go`, `internal/lore/spec.go` |
| Commented files | `server/defaults/character.jsonc`, `server/defaults/universe.jsonc` |
| Plain files | `cmd/docsgen/cards.go` |

## Invariants

- Both examples import, the character in the universe example joins a party, and the inventory rules work as described; every field of the types above appears in them (`internal/space/card_reference_test.go`).
