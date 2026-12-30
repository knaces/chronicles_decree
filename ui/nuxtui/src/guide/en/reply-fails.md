<!-- icon: warning -->
<!-- words: error, failed, no answer, empty, stuck, waiting, 401, 402, 429, 503, rate limit, refused, timeout, retry, problem -->
# When a reply fails

Your message is safe. The notice under it says what went wrong and in most cases has a **Retry** button.

1. Read the notice. Most often it is the key, the balance or a busy provider.
2. Press **Retry**, or switch the model in the [Connection panel](app:panel/chat.connection) and try again.
3. Still nothing? Test the connection under [Connections](app:/connections/connections).

## What do the common errors mean?

- **401 or 403**: the key is wrong, or has no right to use this model. Enter it again.
- **402**: no balance left at the provider.
- **404**: the provider does not have this model any more. Choose another.
- **429 or 503**: too busy, or too many requests. The app waits and tries again by itself.
- **Context full**: the fixed parts do not fit. See [Context size](context.md#it-says-context-tight-or-context-full).

## It waits and nothing happens

The [Activity panel](app:panel/chat.activity) shows what is running, what is waiting and why. You can stop things there.

One chat writes one reply at a time. How many run at once over all chats is set for each provider with **Requests at once**.

## The reply came, but it is bad

- Swipe, or use the arrow beside the reply, for another version.
- Edit your message, or the reply itself. The AI reads the edited text.
- Go back: the menu of a message has **Branch chat from this message** and **Delete everything after this**.
- It keeps happening? Try another model, or look at which instructions are on in the [Prompts panel](app:panel/chat.prompts).

## The reply stops in the middle

Press **Continue** below it. If that happens often, the connection has a small **Response size**: raise it, or leave it empty.

## I think it is a mistake in the app

Use **Report** in the error notice. It writes down the technical details, without your keys and without your texts unless you add them. Nothing is sent: you copy or save it and pass it on yourself.
