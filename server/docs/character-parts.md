# What a character brings to a chat

**Purpose.** A character card can have the same working parts as a universe card: instructions, regex rules, stored values, short commands and displays. They are the same parts with the same code, forms and commands; only whose they are differs. This page owns that difference. The parts themselves: [actions.md](actions.md), [extensions.md](extensions.md), [card-format.md](card-format.md).

## When they apply

- The parts of every character in the party apply, and those of the character the user plays. A muted member's too, since muting only changes who replies ([party.md](party.md)).
- A character inside a universe card has its parts for the chat it joins; joining copies it into the library.
- `{{self}}` is the name of the character in all of its parts. In a rule it is plain text, also where the name has signs such as `.` or `(`; `{{user}}` likewise.

## Instructions

| Call | Gets the instructions of |
|---|---|
| The story's reply | everyone in the party, in party order |
| A member's reply | that member; one call for several members gets those of each |
| The universe's reaction | the members it reacts to |

- Each text stands under a heading with the character's name. In the story's reply `instructions` stand in the cached prefix.
- A member's or reaction call sends that prefix unchanged, so it reads what the story's reply put into the provider's cache, and adds its own part behind the history: `instructions` of the characters it is about, the call's own instruction, then `post_instructions`. The `instructions` are repeated there on purpose: the prefix lists those of everyone, the tail says whose count now. Order and exceptions: [prompting-cache.md](prompting-cache.md#the-storys-prefix-in-other-calls).
- `scope` ([words](card-format.md#narrator-and-party)), `default_toggle` and `required` work as on a universe card. A chat switches one on or off by the name `<character id>/<name>`. At creation a character still inside the universe card has no id, so its switch is named `universe:<key>/<name>` and renamed when it joins.

## Whose messages a rule reads

`scope` of a rule, only on a character card:

| `scope` | Reads |
|---|---|
| `own` (default) | what the character says (`to_party_response`), the universe's direct answer to it (`to_party_generation`), the request for that answer, and its messages on the page |
| `general` | every message its `targets` name, also those of the story, the user and other members |

- The targets narrow it further: `own` with only `to_party_response` is the character's words alone, with only `to_party_generation` the universe's answer alone.
- An `own` rule that names another target is refused with the field at fault; it could never run.
- The id in a chat is `<character id>/<id>`, so the same rule on two cards is two rules, each with its switch in Chat settings > Regex.

## Order

1. The rules of whoever wrote the message: the character for its own words, the universe card for the story.
2. The rest: universe card, then profile.
3. The `general` rules of the other characters.

The last group follows the chat type, without a setting:

| Chat | Order of the others |
|---|---|
| Narrative | party order |
| Free-form party | who should speak next, by the weight of the [turn order](party-chat.md#turn-order) at that moment: waiting, being named, chance |

- In a free-form party the characters who take no turns come after those who do, in party order: muted members and the user's character.
- The order counts the messages before the reply, and chance comes from the newest one's id. So a new version of a reply gets the same order, and nothing is stored. A pass is known only to the window that runs the chat and has no part.
- A rule sees what the rules before it left, so a member's own rule reads its reply before anyone's can change it.
- Request and display rules keep party order in both: request rules shape the prompt the provider has cached, which would change with every turn.

## Stored values

- A chat keeps the values of each character apart, also where two cards use one `ext_uid`: there it is `<ext_uid>@<character id>` (`extensions.OwnedBy`).
- A command or `{{= }}` in a character's text means its own values first, then the universe's, then those of the only other character that has them.
- By hand, or for another one, a name decides: `/store "stats@Mira Vale" hero main get`. A short command that several characters have is refused with the names to choose from.
- Tags of a picture are looked up in the character's own gallery first ([command-expressions.md](command-expressions.md#finding-a-picture)).
- A character that joins gets its starting values, those it does not have yet. No other change of the party adds any, so a value the story removed stays away.
- A character that leaves the party takes its values out of the prompt and the State panel; they stay stored and return with it.
- `GET /chats/{id}/extensions` names whose definition is whose in `owners`; the State panel puts the name before the title.

## Several members at once

One call can write for several members. Nothing mixes when each asks for a tag with its own name, `[{{self}}: mood angry]`, and its rule looks for that tag: [character-condition.jsonc](../defaults/character-condition.jsonc) has two such characters with the same parts. The answer is split by speaker before the rules run, so a tag for somebody else in a member's words is not read by an `own` rule.

## Ownership

| Concern | Owner |
|---|---|
| Shapes shared by both cards | `internal/cardparts` |
| Scope, rule order | `internal/regex` (`OwnedBy`, `applying`, `InTurnOrder`) |
| Whose values a text means | `internal/extensions/owned.go` |
| Which characters a chat has | `internal/space/extension_hooks.go` |
| Turn order | `internal/party/next.go` (`TurnOrder`, the same `lineUp` as the next speaker) |
| Instructions in the prompt | `internal/scroll/contributors.go` |

## Invariants

- A card that works alone works the same beside a copy of itself: no shared id, value or switch (`TestCharactersKeepTheirOwnValues`).
- The order is the same for a reply, its regeneration and what the page shows of it (`TestCharacterRuleOrder`).

## Failure modes

- A definition a character card may not have -> refused when the card is saved, like on a universe card.
- An unclear command -> typed error with the names; nothing written.
