# Free-form party (chat type `party`)

**Purpose.** A chat where the user and the party members are equals: nobody narrates, members answer the user and each other, and they go on by themselves until the user pauses or joins in. It is a type of chat of its own. A narrative chat (`story`, the default) keeps its turns, triggers and scroll as [party.md](party.md) and [chat.md](chat.md) describe them.

## Type

- `chat_type` is chosen when the chat is made and never changes. Rows, variants, branches, search, images and the party roster are the same as in a narrative chat. The UI calls the types Narrative and Free-form party.
- The profile setting `chat.new_type` says what the New chat window starts with: `story`, `party`, or `auto` (default), which takes the type a universe is tagged for, the first of its style tags when it has both, and `story` when it has none. Only the window reads it; `POST /chats` without a type makes a story.
- `send` only writes the user's message (`chat.PostMessage`); no model is called. Replies come from `party {member_ids, after_row_id}`, one member at a time. An `after_row_id` that is no longer the newest message is a conflict and writes nothing, so a user's message that arrives first wins. As no model has a part in it, the user's message is written also while the connection is full or its provider rests after errors.
- A greeting opens the chat as a message of the universe that every member reads. Another greeting can be swiped to until somebody has answered; after that, from a branch.
- Without a narrator, `continue`, `regenerate` of a whole turn and `party` without names are refused. A new version of one reply (`regenerate {row_id}`) works on the newest message.
- History is grouped by message (`scroll.GroupingMessages`), since one user message may be followed by any number of replies.

## Turn order

The server names the next speaker (`party.Manager.Next`, `POST /chats/{id}/party/next`) and writes nothing. It also returns the whole line with what speaks most for each one, which the Party panel shows. Nothing forces who is next: each part below adds to a member's weight, and the heaviest speaks. All are read from the messages since the member's own last turn, so speaking sets them back to nothing.

| Part | Weight | Setting |
|---|---|---|
| Waiting | rounds since its last turn, to the power of 0.75: 1, 2.8 and 8 after 1, 4 and 16 rounds; no limit | `party.chat.waiting` (1; at least 0.25) |
| Cadence | 1 once the member is due: `turn:<any basis>:<n>` counts messages here; on stage is always due | |
| Named by others | 1, each repeat half of the one before, below 2 in all | `party.chat.mentions` (1; 0 ignores names) |
| Named by the user | 3, repeats as above, below 6 in all | the same |
| Keywords | 1 for a message with any of them, repeats as above | |
| Chance | 0 up to the setting for everyone, and 1 for each roll the member's own `probability` won, repeats as above | `party.chat.variety` (0.5; 0 is none) |

- **Waiting is the guardrail.** A round is the time in which all others in line have a turn, so the rule fits a party of any size. Everyone in line collects it, whatever their triggers. It slows down, so a lively exchange can go on, but only it has no limit, so nobody is forgotten. A stronger setting makes the shares more even.
- **Triggers** are those of a member in any chat ([party.md](party.md)). Two members with the same triggers, no chance and no weight on names simply take turns in the order of the roster. A new member has Cadence 1 and its own name, and Cadence 1 for all changes nothing.
- The keyword `{{self}}`, or the name written out, adds nothing to being named: it would count twice. A cooldown of n keeps cadence, keywords and probability quiet for n messages after its turn; waiting and names go on. Scan depth has no part. The newest 200 messages are searched.
- **In line** is who is not muted, has a character, and has a trigger or is on stage to stay. A member with all triggers off speaks only with **Reply now**. One who stays (`sticky`) and is off stage joins once a trigger fired, a name only where it is a keyword, and is on stage from its reply on. It leaves with `OFFSTAGE`, which `prompting.party.chat_leave` offers where silence is allowed. **Reply now** changes no stage.
- Whoever wrote last has nothing to add up, so only the user naming them gives them two turns in a row.
- `TestLineUpLongRuns` and `TestLineUpByTriggers` hold these for a thousand turns, with quiet, talkative and keyword members in parties of 3, 5 and 10.
- Chance is rolled from the id of the message and the member, so a reload or a second window sees the same order and nothing is stored.
- The same weights order the members' rules for everyone's messages ([character-parts.md](character-parts.md#order)).
- Somebody answers the user: until a member has replied to the user's newest message, or to the greeting, the prompt offers no silence (`prompting.party.chat_answer`; afterwards `chat_pass`). **Reply now** never offers it. A provider answer without any text is an error, not silence.
- Nobody there or everyone muted is said as such, with a button to the Party panel; **World reacts** needs a member.
- A member may have nothing to add. It then writes no row, the message counts as its turn (`passed`, sent by the client), and the next in line is asked. When everyone passed, the chat pauses. A failed reply pauses with its error. A reply cut off by a server stop pauses too: the chat shows a note, and Go on clears it and asks anew.
- `party.enabled` off leaves out everyone, the universe too.

## Pace and pause

The windows that show the chat run it: the sync worker asks for the next speaker and queues the reply (rules in `ui/nuxtui/src/shared/party-run.ts`, carried out by `sync/party-conductor.ts`). Nobody writes while no visible window shows the chat, so a closed app spends nothing.

- **One brake:** every reply is followed by a break of its reading time at `party.chat.reading_speed` words a minute (240; 0 is no break; a new chat copies it from the profile). It counts from the first words shown (`RowDoc.shownAt`), so a slow model costs no extra time. The composer shows it, and **Now** skips it. While the user is typing, the next one waits. While new replies are read aloud by themselves, the voice sets the pace: the break lasts until the reply was heard and ends with it. A voice that is stopped, muted, fails, or belongs to a closed window leaves the ordinary reading time.
- `party.chat.wait_for_me` lets one member reply, then waits. `party.chat.reply_limit` (10) is how many replies follow the user at most.
- **Pause** lets the reply being written finish, starts no new one and stops the break (`party.chat.cut_on_pause` cuts the reply off instead); **Go on** lets what is left of the break pass first. After any other pause the next one writes at once. **Stop** always cuts it off, keeps the text, and pauses. A tag on the message box shows both states, that a pause is coming and that it is there, since the user may be typing and forget. Ctrl+Space switches: Alt+Space belongs to Windows and Cmd+Space to macOS. An input method that takes Ctrl+Space for itself, such as a Chinese one on Windows, leaves the button.

## The universe

- It is the setting: instructions, lore and post instructions reach every member. What only a narrator should read has a `scope` without `party`, or with `narrative` ([card-format.md](card-format.md#narrator-and-party)).
- **World reacts** asks for one turn of the universe (`party {world: true}`), at any time.
- With `party.chat.world` on (off by default) it takes turns by itself. It has triggers like a member, `party.chat.world_triggers`, and joins the turn order once any of them fired since its last turn, whether that came by itself or from **World reacts**:

  | Trigger | Fires |
  |---|---|
  | `turn:party:<n>` (default, n = 1; "Auto 1x, 2x, 3x" in the app) | after n rounds of the party |
  | `turn:any:<n>` | after n messages |
  | `keyword:<csv>` | at any of the words |
  | `probability:<0..1>` | by chance, rolled once per message |

- A round here is as many messages as there are members who take turns, at least two; the user's messages count as messages. Muted members and members without a character do not count, since they never speak. The size is read each time, so Auto follows when somebody joins, leaves or is muted.
- After its turn a keyword or chance waits for a round, so the world cannot crowd the members out. A number of messages counts as it was set. It never takes two turns in a row by itself.
- A trigger makes it a candidate, and the turn order decides: the trigger weighs 2 and its waiting at most 1.5, so it usually goes next, but a member the user named goes first.
- Both settings start from the profile (Settings > New chats), can be set in the New chat window, and then belong to the chat ([creation defaults](configuration.md#creation-defaults)).
- Its instruction is the card's `world_turn`, else the profile's `prompting.universe.chat_turn`: short, changes the surroundings, never speaks for a member or the user. The scene limit of a narrative chat does not apply.

## Ownership

| Concern | Owner |
|---|---|
| Type, the user's message, history grouping | chat manager |
| Who is next | party manager (`next.go`) |
| Break, pause, limit, whom to ask | sync worker, one run per chat in the client database |
| Writing the reply | generation manager, as an asked reply ([party.md](party.md)) |
