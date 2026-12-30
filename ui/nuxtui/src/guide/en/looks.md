<!-- icon: palette -->
<!-- words: theme, dark, light, color, font, text size, css, style, interface, ui, custom, skin, design -->
# Change how the app looks

- **Light, dark and colors**: the Display button at the top right.
- **Text size, fonts, spacing, colors of speech**: [Settings > Appearance](app:/settings/appearance?section=Text%20and%20spacing). Changes show at once.
- **Keep a look you like**: give it a name under [Saved looks](app:/settings/appearance?section=Saved%20looks). There you switch between looks later.

## Share a look, or use one from someone else

Under [Saved looks](app:/settings/appearance?section=Saved%20looks), **Export** saves a look as a file and **Import** reads one. If the file contains CSS, you see it before anything changes. Use it only if you trust where it comes from.

## Change more with CSS

If you know CSS, write your own rules under [Custom CSS](app:/settings/appearance?section=Custom%20CSS). If a rule hides something you need, put `?custom-css=off` at the end of the address.

## Make an interface of your own

You can copy the whole interface, change the copy and use it beside the original. This needs work with files and a few commands: [how to make your own interface](https://github.com/knaces/chronicles_decree/blob/main/docs/own-ui.md).

Once its folder is in place, choose it at the top of [Settings > Appearance](app:/settings/appearance).

## My own interface does not open

Put `/nuxtui/` behind the address of the app, for example `http://127.0.0.1:8080/nuxtui/`. That always opens the original, and you can choose it again there.
