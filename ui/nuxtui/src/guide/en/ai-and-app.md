<!-- icon: regex -->
<!-- words: instruction, rule, regex, tag, command, image, picture, stats, health, hp, automation, tool, function, store, transient, choices -->
# Let the AI do something in the app

The AI can only write text. To make a picture or change your health points, it writes a small tag such as `<hp>-4</hp>`, and the app acts on it. That always takes two halves:

1. **An instruction asks for the tag.** It is in the [promptbook](app:/library/promptbook), a [lore entry](lorebooks.md) or a card.
2. **A rule reads the tag.** It takes the tag out of the reply and runs a [command](glossary.md#command). Your own rules are in [Settings > Regex](app:/settings/regex), and a card can bring some.

With one half alone, nothing happens. So each half names its partner: under an instruction you see which rule reads its tag, and in an open rule which instructions ask for it. Click the name to go there.

## The whole circle

1. The AI is **told** what to write and when (instruction).
2. It writes its **reply**, with the tag in it.
3. A **rule** finds the tag and takes it out, so you never see it (response rule).
4. The rule runs a **command**, for example `/image` or `/store`.
5. The app has **new values** or a new picture.
6. With the next message the AI is **told again**, now with the new values.

## Try it: health points

Open a universe of your own in the [Library](app:/library/universes) and fill in three tabs.

**Stored data**, what the app remembers:

- **Add table**, Name `health`.
- **Add field**, Name `hp`, Type **Whole number**, Starts at `20`, Lowest `0`, Highest `20`.
- **Add entry**, Name `you`.
- Under the name of the table is a line that starts with `/store`. You need its second word below. For a universe called Old Mill it is `old-mill`.

**Instructions**, what the AI is told. **Add post instruction** with this text:

```
When {{user}} is hurt or healed in this reply,
end it with the change in health points,
such as <hp>-4</hp> or <hp>+2</hp>.
The tag is hidden from {{user}}.
```

**Regex**, what the app does with it. Under **Response rules**, **Add rule**:

- Replace stays empty, so the tag disappears.
- Starts at `<hp>` and Ends at `</hp>`, so you do not see the tag while the reply is written.
- Find:

```
<hp>([+-]\d+)</hp>
```

- Optional command, with your own second word instead of `old-mill`:

```
/store old-mill health you add {"hp": "$1"}
```

`$1` is what the round brackets in Find caught, here the number.

**Save**, start a chat with the universe and get hurt in the story. The [State panel](app:panel/chat.state) shows the new number, and the AI knows it in its next reply.

## Only now and then

For something that should happen only now and then, use a lore entry with a chance instead of an instruction that is always there. The AI gets it for one reply and follows it more surely. The shipped lorebook **Occasional instructions** has examples: [Lorebooks of this chat](app:chat/lorebooks) > **Attach a lorebook**.

## Which halves come with the app?

- **A picture:** asked for by **Image trigger** in the promptbook, or **Picture of the moment** in Occasional instructions. Read by the rule `image_tag`, which runs `/image`.
- **[Music](music.md) that fits the mood:** asked for by **Music trigger** in the promptbook, or **Music for the scene** in Occasional instructions. Read by the rule `music_tag`, which runs `/music`.
- **Buttons with things to do:** asked for by **Choices** in the promptbook, or **Choices for the player** in Occasional instructions. The app reads them itself, without a rule.
- **A hidden plan before the reply:** asked for by the [COT](glossary.md#cot) instruction, while COT is on. Read by the rule `preplan_summary`, which runs `/lastreply`.
- **Health, items and the like:** the card brings both halves.

Use one instruction for each thing. When two in a chat ask for the same tag, the chat tells you.

## It does not work

- **The tag stays in the reply as text.** No rule reads it, or the rule is off. Look at the line under the instruction. In a chat, a rule can be off in [Chat settings > Regex](app:chat/settings?tab=regex).
- **The AI never writes the tag.** Is the instruction on in this chat? Smaller models forget standing instructions. Give an example of the tag in the text, or use a lore entry with a chance.
- **The tag is gone, but nothing happened.** Then the command failed. For a picture you need a [picture connection](pictures-speech.md). For a value, compare the command with the `/store` line in **Stored data**, letter by letter.
- **A number does not change.** Its field must be of the type **Whole number** or **Number**, not Text.
- **It happens twice.** Two instructions ask for the same tag, or two rules read it.

## More for card makers

Inventories, several characters, limits and layouts are in [Writing cards by hand](https://github.com/knaces/chronicles_decree/blob/main/server/docs/card-format.md).
