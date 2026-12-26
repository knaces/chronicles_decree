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
- In the app, the Advanced tab of the character and universe editors shows the same `data` as JSON. Regex rules and storage of a card have no form yet.

## What each card can define

| | Character | Universe |
|---|---|---|
| Text and lore for the model | yes | yes |
| Regex rules, storage, short commands | no | yes |
| Whole characters that come with it | no | yes |

- The universe card defines the storage and its starting values. Each chat keeps its own values, shared by the whole party.
- A character in `data.characters` is a full character sheet plus a `key`, which stays the same when it is renamed. It does nothing until it joins a chat's party, which copies it into the library.
- `characters_default_on` and `lorebook_default_off` set what a new chat starts with; the chat can choose otherwise.
- Pictures of the card and its characters travel only in an archive (`.tar.zst`), not in a JSON file. More: [libraries-sharing](libraries-sharing.md#characters-and-lorebook-of-a-universe).
- Rules and storage in detail: [extensions](extensions.md), [actions](actions.md), [command expressions](command-expressions.md).

## Regex replacements

A response rule runs when a reply comes in, before it is saved. Its replacement decides what stays in the saved text, on the page, and in later prompts.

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
| `/db ext <ext_uid> <namespace> <entry> delete` | remove the entry |
| `/item <entry> get\|set\|delete` | the same through a command the card declares |

- An entry name with spaces goes in quotes: `/item "healing potion" get`. In a rule, `{{= json("$2") }}` quotes a capture safely.
- There is no append. A rule reads the value, works out the new one, and sets it: `{{= default(items["$2"].qty, 0) + $1 }}`.

## Worked example: an inventory

1. A post instruction asks the model for tags such as `[+2 healing potion]`.
2. The rule `item gained` finds the tag, removes it from the text, and runs `/item "healing potion" set {"qty": 2}`.
3. The next prompt lists the values near its end, and the State panel shows them.

## Worked example: RP stats

[universe-rp-stats.jsonc](../defaults/universe-rp-stats.jsonc) can be imported and played. A post instruction sends the stored stats and asks for a `<stats>` block; rules store each line and remove the block; the State panel shows health and energy as bars. A line that does not fit is dropped and the old value stays.

## What undoes itself

| Change to a reply | Stored values |
|---|---|
| Another version is chosen, or the reply is regenerated | follow the version that shows |
| The newest reply is deleted | go back |
| An older reply is deleted | go back at once for entries no later reply changed; in an entry a later reply changed too, once those later replies are gone |
| The text is edited | stay; tags added in an edit are not read |

Use one entry per item, not one entry holding the whole bag. In a single shared entry, a deleted older reply's items stay for as long as a later reply that also changed the entry stays.

## Ownership

| Concern | Owner |
|---|---|
| Field shapes | `internal/character/types.go`, `internal/universe/types.go`, `internal/regex/schema.go`, `internal/extensions/types.go`, `internal/lore/spec.go` |
| Commented files | `server/defaults/character.jsonc`, `server/defaults/universe.jsonc` |
| Plain files | `cmd/docsgen/cards.go` |

## Invariants

- Both examples import, the character in the universe example joins a party, and the inventory rules work as described; every field of the types above appears in them (`internal/space/card_reference_test.go`).
