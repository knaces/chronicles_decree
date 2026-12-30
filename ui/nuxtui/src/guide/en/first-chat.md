<!-- icon: plug -->
<!-- words: start, setup, begin, api key, token, provider, model, openrouter, nanogpt, new chat, greeting -->
# First connection and first chat

You need two things: a [connection](glossary.md#connection), which is the AI that writes, and a [universe](glossary.md#universe), which is the card you play.

The [guided start](app:do/guided-start) takes you through it. Or do it yourself:

1. Add a connection under [Connections](app:/connections/connections). Pick the provider, paste its key, choose a model, press **Test**.
2. Look at the shipped cards in the [Library](app:/library/universes), or import your own.
3. Start a [new chat](app:do/new-chat): pick the universe, a [scenario](glossary.md#scenario) and your [persona](glossary.md#persona).

## Where do I get a key?

From the account page of the service you use, for example OpenRouter or NanoGPT. It is a long line of letters that lets this app use your account there, and the service bills you for what you use.

The key is stored on your server and never shown again. If you lose it, make a new one at the service.

A model on your own computer needs no key.

## Which model should I take?

One that is made for chat and has a [context size](context.md) of 32k or more. Try a cheap one first: you can switch at any time, also in the middle of a chat, in the [Connection panel](app:panel/chat.connection).

## I have cards from SillyTavern

Open the [Library](app:/library/universes) and choose **Import**. PNG and JSON cards both work. A card becomes a universe with one scenario that has all its greetings, and its lorebook comes along.

## What do I choose in the new chat window?

- **Scenario**: how the story starts. Each one has its own [greetings](glossary.md#greeting), the first message.
- **Your persona**: who you are in the story.
- **Connection**: which AI answers. It starts on your default.
- **Lorebooks** and **Promptbook entries**: extra world facts and extra instructions. Leave them as they are for a first chat.

What is preselected here is set under [Settings > New chats](app:/settings/new-chats).

## The first message

The greeting is already there. Write what you do or say below it and send. Swipe or use the arrows under a reply for another version of it.
