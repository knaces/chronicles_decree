# In-app guide

**Purpose.** Tell people how to do things and what the words mean, at the place where they need it, and take them there. Players do not read a readme or a wiki; the guide answers in a few lines, keeps the depth closed until it is wanted, and links to the exact place in the app.

It is for players. Rules and reasons of the program stay in the design pages, and [docs/glossary.md](../../../docs/glossary.md) is the glossary of the code.

## Writing a topic

The texts are Markdown files in [src/guide/en](../src/guide/en/README.md), readable on GitHub too. This is their only home: other player pages link to them.

| File | Content |
|---|---|
| `README.md` | The list: a `##` heading per group, a line per topic: `- [Title](file.md): what it answers.` |
| `glossary.md` | A `##` heading per term and one or two sentences |
| any other | One topic |

A new topic needs its file and its line in `README.md`:

```md
<!-- icon: plug -->
<!-- words: api key, token -->
# Title

The short answer: a sentence, then the steps.

## A question or a deeper part

Closed in the app until it is opened.
```

- `icon` is a name of `src/design/icons.ts`. `words` are other words people search for.
- Short sentences and known roleplay terms, each linked to the glossary once. No internals and no long introductions. The short answer fits a phone screen. Parts have no headings of their own.
- Name buttons and fields as the screen does, in bold.
- Another language is another folder with the same file names, and a line in `LANGUAGES` (`src/guide/content.ts`).

| Link | Leads to |
|---|---|
| `glossary.md#term` | the term, explained in place |
| `other-topic.md`, `other-topic.md#part` | a topic, with that part open |
| `app:/settings/scroll?section=Context%20split` | a page; `section` (its name or title) or `field` (a config path) opens it, scrolls to it and marks it |
| `app:panel/chat.party?section=party-settings` | a side panel of the chat |
| `app:chat/settings?tab=images`, `app:chat/lorebooks` | a page over the chat |
| `app:do/new-chat`, `guided-start`, `shortcuts` | an action (`GUIDE_ACTIONS`) |
| `https://...` | a new browser tab |

`src/guide/__tests__/guide.test.ts` fails on a dead link, an unlisted topic, an unknown icon, or a place in the app that opens a topic that is gone. `tests/smoke.spec.ts` follows every `app:` link in a browser.

## Where it opens

- **Over the page:** "Help / Guide" in the profile menu, on every page, and in the command palette. From there "Own tab" opens it in a browser tab, and "Beside the chat" as a side panel tab. The panel is also under + of a chat's sides.
- **Where people get stuck:** `GuideButton`, or `guide="topic#part"` on `FieldHelp`, `FormField` and `PanelEmpty`. Use it where one line of help is not enough, not on every field.
- It opens where it was left (`src/guide/state.ts`). With room for both, the list stands beside the topic; else one or the other.

## Guarantees

- **Lazy:** texts and components load when the guide is first opened.
- **Nothing typed is lost:** a link asks through the leave guard of the page. With another dialog open below the guide, the place opens in a new browser tab.
- **A chat is not left:** app pages open over the chat, as from its own menu. A link to a panel uses the chat in view, else the last one; without any it says so and offers New chat.
- A link from the guide's own tab opens in the app's window, or in a new tab when that is closed.

## Ownership

| Concern | Owner |
|---|---|
| Reading, searching | `src/guide/content.ts` |
| What a link means | `src/guide/links.ts` |
| Going there | `src/app/guide-jump.ts`, `src/composables/wanted-field.ts`, `src/components/container/reveal.ts` |
| Drawing | `src/components/guide/` |
