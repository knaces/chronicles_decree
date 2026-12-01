# Plan — Quick replies

> **Status:** archived 2026-11-27. Landed/superseded record: frozen history,
> not current behavior. Any `Remaining`, `Open questions`, `Gaps`, unchecked
> box, or deferred list below is closed or carried in [PLAN.md](../../plans/PLAN.md);
> never read it as pending work.

**Status:** Landed 2026-11-17. Frozen record; see the banner above.

## Goal

Profile-level reusable snippets that insert or send text from the prompt bar
without retyping: greetings, common actions, OOC reminders, `/image` and future
dice prompts.

## Shape

- Named entries with `name`, `text`, optional `shortcut` (`/hi`), optional
  `category`/order. Text may contain the prompt macros (`{{user}}`,
  `{{allparty}}`, …) and `/image`-style commands.
- Storage: the former `user.quickreplies` stub is a profile DB table
  (`quick_reply`, profile schema v5) with CRUD and ordering.
- API: `GET /quickreplies`, `POST /quickreplies/reorder`,
  `GET/PUT/DELETE /quickreplies/{name}` (PUT-by-name upserts).
- UI: a prompt-bar menu/button opens the list; click inserts into the composer
  (or sends when `send` is chosen). The editor is its own **Settings → Quick
  replies** tab (filter, new, create/save/reorder/delete, shortcut
  validation), not a Profile sub-section. Slash shortcuts resolve in the
  composer before send (`/hi` → text), with the existing `/image` command
  taking precedence.
- Composer autocomplete: in command mode (the whole input is a `/` token with
  no trailing text), matching shortcuts open above the prompt bar.
  ArrowUp/Down moves, Enter/Tab inserts the full snippet, Escape closes.
  Typing arguments (`/hi there`) never fights the popup; `/image` is reserved.
- Chat-level overrides are out of scope for the first cut; the profile list is
  the single source.

## Rules

- Name required and unique; text required on save.
- Reordering by array position (like promptbook).
- Deleting an entry never rewrites composer text.
- Macros expand at send time (same pipeline as any prompt), not at insert
  time, so `{{user}}` reflects the current profile.
- `/image` inside a quick reply still queues a manual image; mixed
  text + `/image` follows the prompt bar's existing command parsing.

## Tests

- Storage/API CRUD + ordering, validation.
- Composer slash resolution and insert-vs-send behavior.
- Shortcut autocomplete matching (prefix, case-insensitive, command mode only,
  `/image` excluded, no popup with trailing arguments).
- Macro expansion at send time; `/image` command remains intact.
