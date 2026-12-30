# Backgrounds

**Purpose.** Put a picture behind the messages that fits where the story is. A card's rules or the user choose it; the model only writes the fixed format that the card asks for and is told nothing about pictures.

## Commands

Both work in the composer, in quick replies, and in regex rules ([actions](actions.md)), also on cards without stored values.

- `/background [turn=<id>] <picture id or tags> [pick=random|<n>] [opacity=<1-100>] [fit=fill|fit|stretch] | none` shows a picture that exists. Every tag must match, as in [`picture()`](command-expressions.md#finding-a-picture). `pick` counts from 0; without it the first is taken. A random pick is made once and stored. `none` clears. From the composer, `opacity` or `fit` alone changes the background that is there.
- `/scene [turn=<id>] [<place>[, <time or weather>]] [new]` shows a picture of a place, and has one made when there is none. `new` always makes one. Without a place (composer only) it makes one of where the story is now.

A rule whose search finds nothing changes nothing.

## Model

- **The reply keeps it**, in `meta.background` (`picture`, `opacity`, `fit`) of the chat row, per version: a swipe, an undo or a deleted turn brings the one before back. The background of a chat is the one of its last reply that names one.
- A name whose picture is still being made, failed, or is gone is passed over, so the background before it stays until the new one is ready; `before` keeps those of the same reply.
- `GET /chats/{id}/expressions` returns it as `background`, resolved to a gallery or chat picture.
- **The user's settings win.** They live in the app's appearance settings: whether backgrounds show at all (off by default), the opacity of one that names none, and the highest any gets.

## Finding a place

`/scene` looks at the pictures of the card and of the chat, not at those of characters. It compares loosely (`internal/pictures/place.go`): case, order, plurals and filler words such as "the old" do not count. When several pictures are of the place, time and weather choose between them, then the newest one made in the chat. In doubt it reuses.

## Making a picture

- The picture goes through the normal scene path ([images-media](images-media.md)): the text model writes the description, with `prompting.image.background` in place of the focus, and the picture style is added. It is as large as the pictures of the chat and never taller than wide, without the looks or avatars of characters, and saved in the chat with the place and the rest as tags, so the next visit finds it.
- By a rule it happens only while the chat has `image.scene_backgrounds` on (off by default, copied from the profile). It shares the limit of automatic pictures; while there is no room, the newest request waits. By hand it always works and is not limited.
- **Views of a place** (`image.scenes_per_place`, 1; 0 = no limit): with more than one, a rule that brings the story back to a place shows a view it has and makes another, until there are that many. Views that fit equally well take turns, and the one that shows stays while the story does. Without room in the limit no view waits.
- A place whose picture is still being made waits for that one. `/scene` asks for the requests that wait or run, then reads the pictures, so one that starts or finishes meanwhile is never made and paid for twice.

## Display

The page color lies between the picture and the messages, so at most 10% of the picture shows under text, and quiet text uses a stronger color. The composer is opaque. A new picture replaces the old one once it is loaded. Backgrounds are listed in the Media panel, not under turns; the composer's menu makes a new one.

## Ownership

| Concern | Owner |
|---|---|
| Parsing | `internal/commands` (`background.go`, `scene.go`) |
| Choosing and resolving | `internal/expression` |
| Comparing places | `internal/pictures` |
| `meta.background` and its versions | `internal/chat` (`marks.go`) |
| Asking for a picture, the limit | `internal/images` (`scene.go`, `limit.go`) |
| Drawing, readability | UI (`ChatBackground.vue`) |

## Invariants

- A background never changes text, prompts, or the prompt cache.
- Text on it stays readable whatever the opacity: the UI lays the page color between them.
- A failed picture shows only in Activity.

## Future hooks

- A background per universe or chat that shows before a rule names one.
