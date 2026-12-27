# Card layouts

**Purpose:** let a card say how its stored values look in the State panel, with a few HTML tags and the same `{{= }}` expressions its commands use, without letting a card run or load anything.

A display with a `layout` ([card-format.md](card-format.md)) is drawn by it, once for every entry of its data:

```
{ "name": "people", "data": "stats",
  "layout": <<<
<div class="row"><b>{{= entry }}</b> <mark>{{= value.status }}</mark></div>
<progress value="{{= value.hp }}" max="{{= value.max_hp }}"></progress>
<p class="bad" hidden="{{= value.hp > 5 }}">Badly hurt</p>
>>> }
```

[universe-custom-layout.jsonc](../defaults/universe-custom-layout.jsonc) is a card to import and play that uses three of them.

## What a layout can use

| Part | Meaning |
|---|---|
| `{{= entry }}` | the name of the entry |
| `{{= value.hp }}` | a field of the entry; `{{= value }}` when it is a single value |
| any [expression](command-expressions.md) | `value.hp <= 5 ? "hurt" : "fine"`, `100 - value.xp`, other stored values such as `world.now.place`; no dice or random numbers |
| `div p span b strong i em small h3 h4 ul ol li table tr th td br hr` | as in HTML, in the app's own type and spacing |
| `mark` | a badge |
| `progress`, `meter` | a bar with `value` and `max` |
| `img src="{{= value.look }}"` | a gallery picture, or one for each of a list; `src="lighthouse"` finds it by tags. Small, or as wide as the panel with class `big`. Never an address: nothing is loaded from outside |
| `hidden="{{= condition }}"` | leaves the tag out when the condition holds |
| `class` | `row` (side by side, spread out), `columns` (equal columns that stack when narrow), `box`, `right`, `center`, `big`, `muted`, and the colors `good`, `warn`, `bad`, `accent` |

- A field on its own can be edited where it stands; the result of a calculation cannot. A list field shows as badges.
- Colors are the app's, so a layout fits light and dark. Say what a color means in words too.
- End the text with a line break before `>>>`, so it does not run into the last tag.
- A `label`, `show`, and `actions` work as without a layout; `view` and `fields` do not matter with one.

## Guarantees and failure

- The layout is read before any value is filled in, so HTML or `{{= }}` in a model's text is only text.
- Any other tag, attribute, or class is a mistake: there are no scripts, links, outside images, styles, or loops.
- A mistake never refuses the card. That display shows the plain list and names the mistake with its line, such as `line 4: </div> comes before the <b> of line 2 is closed`. A mistake in an expression shows once there is an entry to draw.
- A layout has at most 16 KB, 16 levels of tags, and a bounded output over all entries.

## Ownership

| Concern | Owner |
|---|---|
| Reading and filling in | `internal/extensions/layout.go`; the result is `layouts` in `GET /chats/{id}/extensions`, and in `POST /extensions/preview` for a definition that is not saved |
| Expressions | `internal/script` |
| Drawing and editing | `StateLayout.vue` in the UI; another UI draws the same tree its own way |
