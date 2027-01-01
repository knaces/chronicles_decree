# Companion setup

**Purpose.** Install the optional sidecar with one command, without running any script file and without blocking server boot when it is not installed.

## Requirements and ownership

- Node.js 20 or newer with npm. On Windows: `winget install OpenJS.NodeJS.LTS`, or the installer from nodejs.org.
- About 400 MB of packages and about 180 MB for the default model.

## Where it is installed

One install per user, outside the app folder, serves every copy of the app, so a new or updated app folder needs no setup:

| System | Folder |
|---|---|
| Windows | `%LOCALAPPDATA%\chronicles-decree\companion` |
| Linux | `$XDG_DATA_HOME` or `~/.local/share`, then `chronicles-decree/companion` |
| macOS | `~/Library/Application Support/chronicles-decree/companion` |

- `packages-<hash>` holds the packages of one lockfile. An app build with another lockfile needs setup once more and installs beside it, so older copies keep working. Setup removes packages that no copy has started for 30 days.
- The app's own script is copied into `packages-<hash>/dist` at a start, named after its content: node finds packages from the script's folder, and app builds with different scripts do not disturb each other.
- `models` holds the downloaded models.
- Several copies of the app can run from it at once. Setup installs into a folder of its own and moves it into place when complete, so a stopped setup or two at once leave nothing half done.

Setup installs into the app folder (`companion/node_modules`, models in `<data>/companion-models`) with `-companion-in-app`, in a source checkout, where that folder has its own packages already, and when there is no user folder. Use the flag for a service or container, whose account is not the one that runs setup, and for a portable copy. An install in the app folder goes before the shared one.
- The server binary owns setup and supervision ([ddecr_companion.1](../../.chronicles_code/designs/ddecr_companion.md)); this folder owns `package.json`, the lockfile, and the sources.

## Setup

| Command | Use |
|---|---|
| `install_companion.cmd` (Windows) / `./install_companion.sh` in a bundle | Runs `chronicles-decree -companion-setup`; arguments such as `-data` are passed on |
| `chronicles-decree -companion-setup` | Install packages, build in a checkout, download and check the default model |
| `chronicles-decree -companion-setup-check` | Report whether the sidecar can be launched |
| `chronicles-decree -companion-force -companion-setup` | Reinstall the packages |
| `chronicles-decree -companion-in-app -companion-setup` | Install into the app folder |
| `chronicles-decree -companion-remove` | Remove packages and models: the shared ones, and those of this app folder and its data folder (pass `-data` when it is not the default) |

- Setup can take several minutes. It says so up front and prints the elapsed time every 15 seconds during a long step.
- For an install in the app folder, pass the same `-data` the server uses, so the model lands in its data folder. From a checkout: `go run ./cmd/chronicles -companion-setup` in `server/`.
- Setup runs `npm ci --ignore-scripts` from the lockfile (without development packages in a bundle), so no package install script runs. On Windows it calls `npm.cmd`, which the PowerShell script policy does not affect.
- A release bundle ships `package.json`, the lockfile, and the built `dist/compressor_server.mjs`.
- A running server picks a finished setup up within a minute. When a sidecar already answers on the port, setup lets it load the model instead of starting a second one for the check (pass the same `-companion-port` when it is not the default).

## Without the sidecar

| Choice | Effect |
|---|---|
| Browser engine (Settings > Compression) | Same compression in the browser; nothing to install |
| No compression | Prompts use the original text |
| Sidecar on another host | Run it there, set `app.companion.autolaunch: false`, point `compression.server.endpoint` at it |

## Invariants and failure modes

- Not being installed is not an error: the server says so once, shows the setup command in Server > Companion, and looks again every minute. Settings > Compression and the Compress button's place say that it is not installed; a companion that fails keeps its own message.
- Server > Companion says where it is installed and shows the command that removes it.
- Windows does not let packages in use be removed; `-companion-remove` and `-companion-force` then change nothing and say to close the app.
- A missing or old Node.js makes setup stop and say how to install it.
- A model download cut off part-way is removed and fetched again on the next load.

## Future hooks

- A device choice (GPU inference) belongs to server supervision and sidecar flags.
