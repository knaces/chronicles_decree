<!-- icon: users -->
<!-- words: group chat, npc, members, narrator, narrative, free-form, muted, on stage, who speaks, reply now, universe reaction, world reacts -->
# Characters and the party

By default one AI tells the story and plays everyone in it. Add a character to the [party](glossary.md#party), and they get replies of their own.

1. Open the [Party panel](app:panel/chat.party) and press **Add member**.
2. They now reply after each reply of the story. Change that with the button **When they reply** in their row.
3. Want one of them to speak now? Press **Reply now** beside the name.

## Narrative or free-form?

You choose this when you start a [new chat](app:do/new-chat), and it stays that way.

- **Narrative**: the universe tells the story and answers you. Party members add to it, and the story waits for you.
- **Free-form party**: no narrator, everyone is equal. The members answer you and each other, and keep talking until you pause or join in.

## Someone speaks too often, or never

The [triggers](glossary.md#trigger) of a member decide. Any one that fires is enough:

- **Cadence**: every so many turns. 1 is always.
- **Keywords**: when one of them comes up in the story. `{{self}}` stands for the name.
- **Probability**: by chance.
- **Cooldown** keeps them quiet for some turns after a reply.

A member without triggers speaks only when you ask.

## What is the difference between muted and removed?

**Muted** members stay in the story, and the AI still knows them. They just do not reply by themselves. **Removed** members are gone from this chat, but not from your library.

**On stage** is for members who come and stay: from then on they reply every turn, until the story or you send them off.

## Does it cost more?

Yes, if each member is written alone: every reply is a request of its own. **Single consolidated** in the [Party settings](app:panel/chat.party?section=party-settings) writes all of them in one request.

Each member can also use a model of their own, for example a cheaper one.

## Can the world react to them?

Yes. **World reacts** in the [Party settings](app:panel/chat.party?section=party-settings) lets the story answer what the members did, right away or with your next message.
