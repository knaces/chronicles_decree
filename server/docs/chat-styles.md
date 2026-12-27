# Chat styles: Narrative and Free-form party

**Purpose.** A chat has one of two styles, `chat_type` `story` or `party`. This page says how they differ and what makes a universe suit one, the other, or both. The mechanics are in [chat.md](chat.md), [party.md](party.md) and [party-chat.md](party-chat.md).

## How they differ

| | Narrative | Free-form party |
|---|---|---|
| Who writes | the universe as narrator; party members react beside it | one member at a time; the universe only when the world takes a turn |
| Who leads | the story, and it waits for the user | nobody; the members go on until the user pauses or joins in |
| Place of the user | the center: every turn starts with the user's message | one of the group |
| What moves it | consequences the narrator decides | what the members want from each other |
| Good at | plots, secrets, danger, rules, stats, choices | banter, debate, shared scenes, many strong voices |
| Weak at | equal voices: the narrator speaks for most people | outcomes: nobody settles whether something works |
| Needs | a universe | a universe as setting, and two or more characters |

## What suits which

- **Narrative:** the card needs one author. It holds a truth the players must not see (a mystery), rules on what succeeds (a game), a block at the end of each reply (choices, stats), or one voice that answers (an assistant, a one-to-one talk).
- **Free-form party:** the card is a place and a reason to talk. Its interest lies in how the people differ, no outcome needs a referee, and nothing in it speaks to a narrator.
- **Both:** the world, its rules and its tone hold for everybody, and what only a narrator should read is an instruction of its own.

## Writing for both

1. Keep "tell the story and play everyone" apart from the world, and give it the scope `narrator`, with `narrative` when it would be wrong for the world's turn in a free-form party ([scopes](card-format.md#narrator-and-party)).
2. Scenario texts have no scope and reach every member: describe the situation, and give nobody a narrator's task there.
3. Write a `world_turn`: what this world does when it moves. It replaces the text of the profile, so it repeats that nobody in the party is written for.
4. Bring the people of a scenario as characters of the universe. In a narrative chat the narrator plays them; in a free-form party they join. `characters_default_on` is for a card made for free-form.
5. Tag it "Narrative", "Free-form party", or both. With both, put the one it leans to first: the order of the tags is kept, and it is the bias.

The tags recommend and bar nothing. A new chat starts with the style tagged first ([setting](party-chat.md#type)), a card without a style tag starts as narrative, and the universe list can be filtered by them.

## Shipped universes

| Universe | Style | Why |
|---|---|---|
| Adventure | Narrative | ends each reply with choices and keeps the hero's state |
| Assistant | Narrative | one voice answers |
| Direct Chat | Narrative | one character, one to one |
| Mystery | Narrative | the narrator holds the truth and the case notes |
| TTRPG | Narrative | a game master decides outcomes and keeps stats |
| Drama | both, Narrative first | how people behave holds for everyone; Robin, Lady Maren and Alex can join as characters, but most scenes are the user and one other person, with the rest of the world told around them |
| LIES | both, Narrative first | world, causality, voices and conflict rules are for all; plot, pacing and hidden notes are the narrator's and only in narrative chats. In a free-form party, let the world take turns (below) |
| Tavern | both, Free-form party first | a room full of people, with or without a narrator |
| Open Table | Free-form party | four people of different minds talk something over |
| Long Road | Free-form party | four travelers with their own reasons share a road |

## A stronger world in a free-form party

Where the world itself carries the story, as in LIES, switch on **The world takes turns** in the Party panel (`party.chat.world`, off by default) or already in the New chat window. **Auto 1x** (`party.chat.world_triggers`: `turn:party:1`) gives it one turn per round of the party: after four messages with four members. 2x and 3x make it rarer; a number of messages below the size of the party, such as `turn:any:3`, makes it come more often. **World reacts** asks for one turn at any time ([party-chat.md](party-chat.md)).

## Guided add

The universe step writes instructions that suit everyone and gives a part its own scope only where it is for one role or style. Writing for a style (`style` in the request, [guided.md](guided.md#core-concepts)) steers these scopes: Narrative puts the narrator's part into one scoped instruction, Free-form party goes without one.

Not tried with a real model: the two free-form universes, the `world_turn` texts, and the style instructions.
