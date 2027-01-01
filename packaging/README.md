# Packaging

Installer, container, and release archive assets. Consumes the release bundle assembled by root `scripts/build.*` into `dist/<os>-<arch>/`; packaging defines no product rules (see [ddecr_architecture.10](../.chronicles_code/designs/ddecr_architecture.md)).

## Inputs and outputs

Input: `dist/<os>-<arch>/` containing `chronicles-decree` (`chronicles-decree.exe` on Windows), `VERSION` (single line), `LICENSE`, `THIRD_PARTY_NOTICES.txt`, `defaults/`, `themes/nuxtui/`, `companion/`, plus platform overlay files from `packaging/<os>/` (`install.sh`, `chronicles.service` on Linux).

Outputs:
- `dist/chronicles-decree-<version>-<os>-<arch>.tar.gz` for `linux-*` bundles, `.zip` for `windows-*` bundles.
- The program is `chronicles-decree`. Folders, the service, its user, the container, and `CHRONICLES_*` variables use the short name `chronicles`.
- Installed Linux service: files in `/opt/chronicles`, private data in `/var/lib/chronicles`, unit at `/etc/systemd/system/chronicles.service`.
- Container image built from `packaging/container/Dockerfile`.

## Layout

| Path | Purpose |
|---|---|
| `linux/install.sh` | Linux installer; overlay file copied into `dist/linux-amd64/` |
| `linux/chronicles.service` | systemd unit template (`@USER@`, `@GROUP@`, `@DATA_DIR@`, `@INSTALL_DIR@`, `@ENV_FILE@`) rendered by `install.sh` |
| `container/Dockerfile`, `container/entrypoint.sh` | non-root image consuming `dist/linux-amd64/` |
| `container/compose.yaml`, `container/README.md` | server install with Docker Compose and its guide |
| `container/Dockerfile.dockerignore` | narrows the repo-root build context to the bundle + entrypoint |
| `archive.ps1`, `archive.sh` | wrap `dist/<os>-<arch>/` bundles into archives under `dist/` |

## Package and archive

1. Build bundles: root `scripts/build.ps1` (Windows) or `scripts/build.sh` (Linux/macOS) into `dist/<target>/`.
2. Create archives: `packaging/archive.ps1` or `packaging/archive.sh`.

Archive flags: `--dist DIR` / `-Dist DIR` (default `<repo>/dist`), `--target <os>-<arch>` / `-Target` (repeatable; default every `linux-*`/`windows-*` directory under `dist/`). Each archive has one top-level folder `chronicles-decree-<version>-<target>/`; it holds only the files the build listed in `dist/<target>.files`, never `data` or installed companion packages. `VERSION` is preserved unchanged and missing bundle inputs fail early. Linux tarballs carry explicit modes: the server binary, `install.sh`, and `companion/setup.sh` are `0755` on Linux hosts and when `archive.ps1` runs on Windows (native .NET tar writer, no external `tar` needed); `archive.sh` needs `zip` for `windows-*` targets.

VERSION check: every asset requires `VERSION` to be a single non-empty line; `install.sh` and the container entrypoint fail when binary `-version` differs from `VERSION`; `archive.ps1`/`archive.sh` verify the archived entry `chronicles-decree-<version>-<target>/VERSION` exists.

## Linux install (systemd)

Extract `chronicles-decree-<version>-linux-amd64.tar.gz` and run from the extracted folder:

```
sudo ./install.sh
./install.sh --check      # validate bundle + VERSION/-version, no changes
./install.sh --dry-run    # validate, print planned actions and rendered unit
```

Installer flags: `--bundle DIR` (default: script directory), `--install-dir DIR` (`/opt/chronicles`), `--data-dir DIR` (`/var/lib/chronicles`; refused inside the program's own `defaults`, `themes`, or `companion` folder, which an update replaces), `--user NAME` (`chronicles`), `--group NAME` (same as user), `--env-file PATH` (`/etc/chronicles/chronicles.env`), `--unit-dir DIR` (`/etc/systemd/system`), `--no-start`, `--dry-run`, `--check`.

Path values may contain only letters, digits and `. _ / + -`; user and group names start with a letter or `_` and contain only letters, digits, `_` and `-`. Anything else is rejected, because systemd would interpret it inside the unit.

Install actions:
- create system group/user `chronicles` with a nologin shell when missing;
- install the bundle to `/opt/chronicles` (root-owned read-only; an existing `companion/node_modules` is preserved on upgrade);
- create the private data directory `/var/lib/chronicles` (`chmod 0700`, owned by the service user);
- render `chronicles.service` with `Restart=on-failure`, `RestartSec=5`, `TimeoutStopSec=15`, `NoNewPrivileges=true`, `PrivateTmp=true`, `ProtectSystem=full`, `ProtectHome=true`, `UMask=0077`;
- enable and restart the unit unless `--no-start`.

Manage the service: `systemctl status chronicles`, `journalctl -u chronicles -f`, `systemctl stop chronicles`.

A portable bundle has `install_companion.cmd` (Windows) or `install_companion.sh`; the systemd install below uses the installed binary instead. It installs once per user, for every copy of the app ([setup](../companion/docs/setup.md#where-it-is-installed)); a service has its own account, so it keeps the companion in its app folder.

Optional companion (Node.js 20+): run `sudo /opt/chronicles/chronicles-decree -companion-in-app -companion-setup -data /var/lib/chronicles` once (installs `/opt/chronicles/companion/node_modules` and downloads the model), then `sudo chown -R chronicles:chronicles /var/lib/chronicles`; the running server picks it up. Without it server compression is unavailable and turns stay uncompressed; boot and chat never block.

## Container

Server install with Docker Compose (setup, HTTPS, backup, update): [container/README.md](container/README.md). Without Compose, after `dist/linux-amd64/` exists, run from the repository root:

```
# <version>: the text in dist/linux-amd64/VERSION, with + written as - (an image tag may not hold +)
docker build -f packaging/container/Dockerfile -t chronicles:<version> .
docker run -d --name chronicles --stop-timeout 40 -p 8080:8080 -v chronicles-data:/var/lib/chronicles chronicles:<version>
```

- The image takes only the program's own files from `dist/linux-amd64/`: an interface of your own, added companion packages, and a `data` folder there stay out of it.
- Image runs as uid/gid `10001` (`chronicles`); bundle is installed under `/opt/chronicles`; `/var/lib/chronicles` is a named volume.
- First account: the server log prints a `setup_code` (`docker logs chronicles`) that the setup page asks for, because a browser that comes through a published port is not on the server's own network address. Without a password, every device in the home network gets in.
- `-p 8080:8080` also opens the port to other machines; `-p 127.0.0.1:8080:8080` keeps it to this one.
- HTTPS for other devices (Server > Other devices): the container sees only its own address, so choose "Another address", enter the host's, use a port above 1023 such as 8443, and publish it with `-p 8443:8443`.
- Bind mount: make the host directory writable by uid `10001`.
- Args after the image name are passed to the server and override env: `docker run ... chronicles:<version> -listen 0.0.0.0:9090 -static-fallback=false`.
- `container/entrypoint.sh` verifies binary `-version` equals `VERSION`, checks the effective data directory is writable, then execs the server.
- The image bundles the companion without Node.js; without a configured sidecar server compression is unavailable (browser compression still works).

## Env and flags precedence

Binary (`server/cmd/chronicles/main.go`): CLI flags > environment (`CHRONICLES_*`) > built-in/exe-relative defaults. Flags: `-data`, `-listen`, `-port`, `-companion-autolaunch`, `-companion-port`, `-defaults`, `-themes`, `-default-theme` (the UI of the login page and of new accounts, instead of the setting), `-static-fallback`, `-version`, plus companion setup flags (`-companion-setup`, `-companion-setup-check`, `-companion-force`, `-companion-in-app`, `-companion-remove`). Env: `CHRONICLES_DATA`, `CHRONICLES_LISTEN`, `CHRONICLES_PORT`, `CHRONICLES_COMPANION_AUTOLAUNCH`, `CHRONICLES_COMPANION_PORT`, `CHRONICLES_DEFAULTS`, `CHRONICLES_THEMES`, `CHRONICLES_DEFAULT_THEME`, `CHRONICLES_STATIC_FALLBACK`, and `CHRONICLES_ACME_DIRECTORY` (no flag; certificate trials). `server.listen` resolves shipped app defaults <- `system_config` (admin) <- flag/env; details in [ddecr_storage.8](../.chronicles_code/designs/ddecr_storage.md).

| Deployment | Base env | Overrides |
|---|---|---|
| systemd unit | `CHRONICLES_DATA`, `CHRONICLES_DEFAULTS`, `CHRONICLES_THEMES` from unit `Environment=` | `/etc/chronicles/chronicles.env` (`EnvironmentFile=-`) overrides unit env; CLI flags added in a systemd drop-in override env |
| container | `CHRONICLES_DATA=/var/lib/chronicles`, `CHRONICLES_DEFAULTS=/opt/chronicles/defaults`, `CHRONICLES_THEMES=/opt/chronicles/themes`, `CHRONICLES_LISTEN=0.0.0.0:8080` | `docker run -e ...` overrides image env; args after the image name override env |

The unit's `ProtectHome=true` and `ProtectSystem=full` require the data directory to stay on a service-writable system path (default `/var/lib/chronicles`).

## Verification

Local checks without a full release build: build bundles with `scripts/build.*`, then run `node --test scripts/bundle.test.mjs`, `linux/install.sh --bundle <bundle> --check`, `--dry-run`, `archive.ps1 -Dist <fixture-dist>`, `bash -n` on shell assets, and `docker build` when a Docker daemon is available. CI builds both bundles, archives them, unpacks and checks the Windows zip, and starts the container through `container/compose.yaml` (health, first account, backup, restore). Release checks: both target bundles assembled from one UI build with base `/assets/`, no `AGENTS.md` under `defaults/`, `VERSION` equals binary `-version`, archives created under `dist/`.
