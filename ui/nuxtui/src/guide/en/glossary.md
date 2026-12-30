# Glossary

## Universe
The card you play: one character, one event or a whole world. It holds the instructions for the AI, scenarios, characters and lore.

## Scenario
One way a story of a universe starts, with its own instructions and greetings. You pick it with a new chat and can change it later.

## Greeting
The first message of a chat, written in advance. A scenario can have several to choose from.

## Persona
The character that you are in a chat. `{{user}}` in a card stands for its name.

## Connection
The AI that writes: a provider or a program on your computer, a model and its settings.

## Token
What models count text in. An English word is a little more than one token, so 1000 tokens are about 750 words.

## Context
Everything the AI sees for one reply. Its size is counted in tokens. More: [Context size](context.md).

## Turn
Your message and all the replies to it.

## Lore entry
A fact about the world that joins the prompt when it matters, for example when its keyword comes up.

## Lorebook
A list of lore entries. Universes, characters and chats can have one, and you can keep your own in the library.

## Compression
Older turns are shortened before they are sent: filler words go, the meaning stays. What you read in the chat does not change.

## COT
Short for chain of thought: a brief plan the AI writes before its reply. You do not see it in the chat. For very old turns it is sent instead of the full text.

## Promptbook
Your own extra instructions for the AI, such as style or length. You switch them on per chat.

## Party
The characters who get replies of their own in a chat. More: [Characters and the party](party.md).

## Trigger
What makes a lore entry join or a party member reply: a keyword, every so many turns, or chance. More: [Triggers](lorebooks.md#which-triggers-are-there).

## Character
A person with a description, a look, a personality and pictures. It can join a party or be your persona.

## Swipe
Another version of a reply. All versions are kept, and the one you see is the one that counts.

## Branch
A copy of a chat up to one message, to try another way without losing the first.

## Panel
A list or tool beside the chat, such as Party or Lore. It can also float or open in a window of its own.

## Transient
Sent only on the turns it fires, instead of staying in the prompt.

## Regex rule
Find and replace for texts: in what is sent to the AI, in its reply, or only in what you see. A card can use rules to run commands.

## Command
A line that starts with `/` in the message box, such as `/image`. Type `/` to see them all.

## Quick reply
A button or shortcut for a text you send often.

## Prompt
The whole text that the AI gets for one reply. The app builds it from the instructions, the card, the lore, the story and your message.

## Provider
The service or program that runs the model, such as OpenRouter or KoboldCpp.

## Model
The AI itself. Models differ in how they write, how much they can read and what they cost.

## API key
A secret line of letters that lets the app use your account at a provider. Give it to nobody.

## Tracked value
A number, text or list that a card keeps count of. More: [Tracked values](tracked-values.md).

## Companion
A small helper program that does the compression, and can find lore by meaning. The app works without it.
