# Companion setup

**Purpose.** Install the optional sidecar with one command, without running any script file and without blocking server boot when it is not installed.

## Requirements and ownership

- Node.js 20 or newer with npm. On Windows: `winget install OpenJS.NodeJS.LTS`, or the installer from nodejs.org.
- About 400 MB of packages in `companion/node_modules` and about 180 MB for the default model in `<data>/companion-models`.
- The server binary owns setup and supervision ([../../server/docs/companion.md](../../server/docs/companion.md)); this folder owns `package.json`, the lockfile, and the sources.

## Setup

| Command | Use |
|---|---|
| `install_companion.cmd` (Windows) / `./install_companion.sh` in a bundle | Runs `chronicles -companion-setup`; arguments such as `-data` are passed on |
| `chronicles -companion-setup` | Install packages, build in a checkout, download and check the default model |
| `chronicles -companion-setup-check` | Report whether the sidecar can be launched |
| `chronicles -companion-force -companion-setup` | Reinstall the packages |

- Setup can take several minutes. It says so up front and prints the elapsed time every 15 seconds during a long step.
- Pass the same `-data` the server uses, so the model lands in its data folder. From a checkout: `go run ./cmd/chronicles -companion-setup` in `server/`.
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

- Not being set up is not an error: the server says so once, shows the setup command in Admin > Compression server, and looks again every minute.
- A missing or old Node.js makes setup stop and say how to install it.
- A model download cut off part-way is removed and fetched again on the next load.

## Future hooks

- **D-087** packaging options (a bundled Node.js runtime) keep the same setup and protocol contract.
- A device choice (GPU inference) belongs to server supervision and sidecar flags.
