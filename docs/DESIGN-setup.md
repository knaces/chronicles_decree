# Design decisions: connection and setup

**Purpose.** Product decisions about networks, devices, providers and installation, each with its reason. The principles and the other decisions are in [DESIGN.md](DESIGN.md); the linked page owns how it works.

## Decisions

- Everything works over plain HTTP on a home network, so nothing depends on a Service Worker or Web Locks. Dictation is the exception: browsers give the microphone only to HTTPS or localhost.
- The first setup asks the few server questions that are hard to find later: who uses it, who can open the app, whether the companion is used, and the two settings that depend on these. Compression is recommended for everyone; lore by meaning costs processor time and starts off for several people. All are filled in, so creating the account is enough. Who uses it is not stored, because it only suggests the rest. Sign-in times, upload sizes, proxies and public links stay out: their defaults are safe and rarely change (2026-12-28).
- Opening the app to other devices needs a password on the account, since nobody there could sign in without one. The change applies at once: a restart in the middle of a setup looks like a crash.
- HTTPS for other devices is built in and optional: no separate proxy, no certificate to install, and no port opened to the internet. The DNS provider list stays small, so each one can be explained and checked ([home-access](../server/docs/home-access.md)).
- Windows of the UI read and write only the local database; one SharedWorker talks to the server, over REST and SSE ([blueprint](../ui/nuxtui/docs/blueprint.md)).
- An ended session is the only signal to reload the UI. A server update ends every session, so no version checks are needed. A lost connection never blocks an open page.
- An API starts with its provider, and only what that provider needs shows. The provider is a preset, not saved: the row keeps protocol and address. Plain OpenAI compatibility is enough for services that add to it ([provider presets](../server/docs/provider-presets.md)).
- A subscription is used only the way its provider offers it to other apps. ChatGPT plans have such a sign-in ([ChatGPT plan](../server/docs/chatgpt-plan.md)); borrowing another program's client id can cost the user the account (2026-12-27).
- A model on the user's computer is called by the server directly, without a bridge in the browser ([providers](../server/docs/providers.md)).
- Setup on Windows never starts from a PowerShell script (blocked by default) or needs Python. The companion is optional, runs on Node.js, and can be switched off, so nothing starts it, looks for it or mentions it; the first setup asks, because a line in the console is easily missed. Node.js is not bundled; the installer points to the official download. It is installed once per user, outside the app folder, because the user replaces the app folder with every build (2026-12-28); a feature that lacks it says that it is not installed, never "try again later".
- A problem report is made by hand and shown first; the app has no telemetry and never sends anything by itself. Keys, addresses and names always stay out, chat texts unless the user includes them ([problem-report](../server/docs/problem-report.md)). Requests and error texts of model calls are kept for a limited time, since old ones become useless; counts and costs stay ([usage](../server/docs/usage.md)).
- An API on the user's own computer starts with one request at once; hosted ones start without a limit ([reason](../server/docs/picture-programs.md)).
