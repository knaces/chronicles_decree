# The online file

**Purpose.** Let what changes faster than the app reach it without an update: models tried for a job, and later the newest official release for each platform. One file in the public repository, read now and then.

## The file

[`server/defaults/online.json`](../defaults/online.json) is both the shipped copy and the online source (its address on the `main` branch is `Source` in `internal/online`). Changing it on `main` is the whole publication.

| Section | Holds |
|---|---|
| `version` | Format number. The app leaves a file with another number alone, so raise it only when older apps must not read it. |
| `updated` | Date of the last change, `YYYY-MM-DD`. The copy with the later date counts; raise it with every change. |
| `models` | `name`, `where` (`local` or `provider`), `for` (`reword`, `summary`, `music`), `size` (file and the graphics card it was tried on), `note`, `link` (https) |
| `releases` | By platform: `version` (as in the root `VERSION` file, without `+<commit>`), `date`, `link`. Empty until there is an official release; nothing shows it yet. |

A model is listed only after somebody tried it for that job, and its note says what was seen. New sections and fields may be added at any time: the app skips what it does not know.

## Guarantees

- **It only informs.** The app shows names and notes as plain text. It never picks a model, changes a setting, or runs anything because of the file.
- **Nothing about the user is sent:** a plain download with a fixed app name, no version, no account.
- **Never in the way.** `GET /online` answers at once with the copy that is there. If it is older than a day, a new one is fetched behind the answer, so an app nobody looks at asks nothing.

## Ownership

| Concern | Owner |
|---|---|
| Reading, daily download, kept copy (`cache/online.json` in the data folder) | `internal/online` |
| Download and whole-file replacement, shared with the model catalogs | `internal/webfile` |
| "Models tried for this" below a connection | UI `TriedModels.vue`: Rewording and Making music (Connections > Defaults), LLM method (Settings > Compression) |

## Failure modes

- No internet, an error, or a file that does not parse -> the copy at hand stays, next try after an hour at the earliest.
- An updated app with a newer shipped copy -> the shipped copy counts until a later one is downloaded.
- No copy at all -> an empty list, and the UI shows nothing.
