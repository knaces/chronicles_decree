# Make your own interface

You can change how the app looks and works by making a copy of its interface and editing the copy. The original stays beside it, so you can always go back.

**Try the small ways first.** Settings > Appearance has fonts, sizes, spacing, colors of speech, saved looks and your own CSS. They need no building and survive every update. Make a copy of the interface when you want to move, add or remove parts.

## What you need

- The source code of the version you run: the folder you built the app from ([Install](../readme.md#install)), or the same version from GitHub.
- [Node.js](https://nodejs.org/) 22.12 or newer.
- A text editor.

In the steps the copy is called `my-ui`. Choose any name of lowercase letters, digits and `-`. It becomes part of the address, so use the same name everywhere. Names that the server uses itself, such as `chats` or `media`, do not work; the app tells you if you picked one.

## 1. Copy

Copy the folder `ui/nuxtui` to `ui/my-ui`. If it contains `node_modules` or `dist`, leave those two out: they are large and are made again.

Then get the parts it is built from, once:

```sh
cd ui/my-ui
npm ci
```

## 2. Change something

A first change that is easy to see: open `src/components/container/AppTopBar.vue`, search for `>Chronicles Decree<` and write another name in both places.

| You want to change | Look in |
|---|---|
| Colors of the color sets | `src/design/looks.css` |
| Sizes, spacing, shapes | `src/design/theme.css` |
| Icons | `src/design/icons.ts` |
| The pages | `src/views/` |
| Parts of the pages (chat, library, settings) | `src/components/` |

To see changes while you type, run `npm run dev` and open `http://localhost:5173`. This is a play version with invented data. Log in as `admin` with the password `admin`. It does not touch your chats. Stop it with Ctrl+C.

## 3. Build

```sh
npm run build
```

This makes the folder `ui/my-ui/dist`. If it stops with an error, the message names the file and the line.

## 4. Put it in the app

Copy the **contents** of `ui/my-ui/dist` into a new folder `themes/my-ui`, beside the `themes/nuxtui` that is already there. The `themes` folder is in the same folder as the program. `themes/my-ui/index.html` must exist afterwards.

You do not need to restart the app. With Docker, see [Docker server](../packaging/container/README.md#your-own-interface).

## 5. Use it

Open Settings > Appearance and choose `my-ui` under **Opens after login**. From then on the address of the app opens your copy, the login page too. **Open it now** goes there at once.

On a server with several accounts, each person chooses for themselves. An administrator decides under Server > System > Interfaces which ones can be chosen, and which one shows the login page and is given to new accounts.

## Go back

- Choose `nuxtui` in the same place.
- If your copy does not open at all, add `/nuxtui/` to the address, for example `http://127.0.0.1:8080/nuxtui/`. That is always the original. Choose it there.
- Or delete the folder `themes/my-ui`. The app opens the original and says that yours is gone.

## Good to know

- **Your copy has settings of its own.** Looks, panels and other display settings start fresh in it, and changing them does not touch the original's. Chats, cards, connections and Settings that concern the AI are the same in both. To take a look along, export it under Settings > Appearance > Saved looks and import it in the copy.
- **After an update of the app** your copy is still there, but it is as old as when you made it. If the update changed how the server answers, parts of the copy can stop working. Take the new source, make your changes there again (or merge them with Git), and build.
- **After another change** build again, empty `themes/my-ui`, copy the new files in, and reload the page.
- **Only use interfaces from people you trust.** An interface can do everything you can do in the app, also read your chats.
- **From scratch:** any folder with an `index.html` works, in any framework, as long as its files are requested under `/<name>/`. The server's addresses are listed in [routes](generated/routes.md); the rules for folders are in [static-host (ddecr_access.28)](../.chronicles_code/designs/ddecr_access.md).
