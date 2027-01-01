# Cards with pictures

**Purpose.** How a card file brings its pictures along, and how a card uses them. The rest of the format: [card-format.md](card-format.md).

## One file with everything

Export "With pictures" gives a `.zip` that anyone can import, with nothing to attach afterwards. To make one by hand, pack the card file and a folder `media`:

```
my-card.jsonc                      the card file, under any name
media/harbor, night.png            tags "harbor" and "night"
media/lighthouse.png
characters/mara/media/calm.png     of the character with the key "mara"
characters/mara/media/angry-1.png  tag "angry", id "angry-1"
characters/mara/media/angry-2.png
```

- The file name gives the tags, with commas between them. A number at the end is no part of the tag. `expression joy.png` becomes the feeling `expression:joy`.
- The first picture is the avatar. For another order, notes, or tags a file name cannot hold, add `media/manifest.json`; an export has one to copy from: `{"version": 1, "assets": [{"file": "calm.png", "short_id": "calm", "tags": ["calm"], "note": ""}]}`.
- PNG, JPEG, WebP or GIF, up to 8 MiB each, and 256 MiB for the whole file.
- A field of type `image` or `images` can start with one of them: put its tag or id in the field's `default` or in `init`. For a character these are its own pictures first.
- A scenario's `cover` names one of them by id or tags. People see it where they pick the scenario and in the Card panel; the model never gets it.
- A link in a value is text. It is never opened or loaded, also not in an image field.

## Worked example: pictures

[universe-pictures.zip](../defaults/universe-pictures.zip) can be imported and played. It is [universe-pictures.jsonc](../defaults/universe-pictures.jsonc) packed with the [folder](../defaults/universe-pictures) beside it, and shows a picture for the place, for each person, and for what is carried. Pictures are for the player only, so the parts are the usual ones:

1. The post instruction asks for a block with lines such as `Mara | angry`, and names the scenes. For Mara it lists the tags her pictures have, with `{{= join(tags("Mara")) }}`; that is a choice of the card, and a card can name the words itself instead ([telling the model (ddecr_chat.46)](../../.chronicles_code/designs/ddecr_chat.md)).
2. A rule reads the line and stores the picture it finds: `/person "Mara" add {"look": {{= json(picture("Mara, angry", "random")) }}}`. The same rule puts it beside the reply with `/expression`.
3. The field `look` has the type `image`, and the display draws it. `init` fills it for the first message, with the tag or id of a picture from the file.

Every picture has an id, such as `angry-2`, which you can change in the gallery. [How the search works (ddecr_chat.46)](../../.chronicles_code/designs/ddecr_chat.md).

## Ownership

| Concern | Owner |
|---|---|
| The `.zip`: layout, limits, what is refused | `internal/bundle` ([libraries-sharing (ddecr_library.1)](../../.chronicles_code/designs/ddecr_library.md)) |
| Galleries, file names as tags, `media/manifest.json` | `internal/media` ([images-media (ddecr_media.1)](../../.chronicles_code/designs/ddecr_media.md)) |
| Finding a picture by tags or id | `internal/pictures` ([command-expressions (ddecr_chat.46)](../../.chronicles_code/designs/ddecr_chat.md)) |
