# Deployment (Linux)

The server is a single static Go binary that also serves the built web UI and
reads universe templates from disk. `modernc.org/sqlite` keeps the build pure Go
(`CGO_ENABLED=0`), so the target needs no compiler, Node, or SQLite libraries at
runtime.

## Build

On the Linux host (CachyOS/Arch):

```bash
sudo pacman -S --needed go nodejs npm
./scripts/build.sh --target linux-amd64 --tar
```

`--clean` (or `-Clean` on PowerShell) removes the target package and the built
`webui/default` before building, so deleted UI assets or templates cannot
linger. Combine it with a normal build (not `--skip-webui`) after deleting
files from `webui/app` or `defaults/`.

If the distro Go is older than `go.mod` requires, Go's toolchain download
(`GOTOOLCHAIN=auto`) fetches the matching version on first build.

From Windows (no Linux toolchain needed):

```powershell
.\scripts\build.ps1 -Target linux-amd64 -Tar
```

The web UI is platform-neutral, so the Windows build produces the same package.

Both scripts stamp `main.buildVersion` from `git describe --tags --always
--dirty`; override with `--version` / `-Version`. Release tags follow SemVer
(`vMAJOR.MINOR.PATCH`) once the structure freezes; until 1.0 the packaged
`VERSION`/`-version` still must match the tag, but data compatibility is not yet
promised. See [versioning.md](versioning.md).

### Output

```
builds/linux-amd64/
  chronicles-server          static binary (version-stamped)
  chronicles-dbtool          backup/check helper (no Go needed on the host)
  defaults/                  defines/ + configs/ + universe/character templates
  webui/                     index.html + built default UI
  packaging/                 systemd unit, install/uninstall, README
  companion/                 Python LLMLingua-2 companion (optional autolaunch)
  VERSION
builds/chronicles-decree-linux-amd64.tar.gz
```

Every target (including a Windows host build) packages into `builds/<target>/`;
the outputs below use `linux-amd64` as the example.

### Compression companion

`companion/` ships with the package but is not a Go component. The app
autolaunches it when `defaults/configs/app.json` has
`app.companion.autolaunch: true` (default port `8099`). Install its Python
requirements once and make the interpreter reachable by the service:

```bash
cd /opt/chronicles-decree/companion
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
```

The supervisor prefers `app.companion.python`, then `app.companion.venv`, then
`companion/.venv`, then `python3`/`python` on PATH; set `app.companion.python`
to pin an interpreter or `app.companion.venv` when the venv lives outside the
install directory. The startup log names the script and the interpreter it will
launch. With
`autolaunch: false`, run the companion yourself (`python3 compressor_server.py
--host 127.0.0.1 --port 8099`) or point the profile's compressor endpoint at
another instance. If the companion is absent the server worker falls back to
its heuristic.

### Runtime overrides

Shipped defaults are read-only package files and strict: an unknown key or a
wrong type stops startup with the file and dotted key (for example
`configs/app.json: unknown key "app.listn"`). To tune runtime settings without
editing the package, drop JSONC files in `<data>/defaults/configs/`:

```jsonc
// $CHRONICLES_DATA/defaults/configs/local.json
{
  "app": {"port": 8090, "compression": {"rate": 0.6}},
  "user": {"scroll": {"cache": {"ttl_secs": 43200}}}
}
```

Only `app.*` and `user.scroll.*` are accepted there; the override merges after
the shipped configs (winning per field), and `scripts/backup.*` snapshots carry
it. Prompt text (`defines/`) is never overridden from there: copy it into a
profile promptbook entry instead.

## Install

```bash
tar -xzf chronicles-decree-linux-amd64.tar.gz -C /tmp
sudo bash /tmp/linux-amd64/packaging/install.sh
```

The installer:

- creates the `chronicles` system user;
- installs to `/opt/chronicles-decree` and data to `/var/lib/chronicles-decree`
  (0700, owned by the service user);
- writes `/etc/chronicles-decree.env` (`CHRONICLES_DATA`, `CHRONICLES_LISTEN`);
- installs and enables `chronicles-decree.service` and starts it;
- waits for `GET /healthz`.

Options: `--prefix`, `--data`, `--user`, `--listen`, `--no-start`.

> A cross-built tarball from Windows stores mode 0666. The installer fixes the
> binary modes; add `chmod +x` if you want to run the binary directly from the
> extracted folder.

## First-run setup

Setup is **loopback-only** (the auth layer refuses setup from non-loopback
addresses). From your workstation:

```bash
ssh -L 8080:127.0.0.1:8080 <you>@<mini-pc>
# open http://127.0.0.1:8080
```

After setup, the default service binds `0.0.0.0:8080` for LAN access. Open the
port in the firewall if needed. For internet exposure, either pass
`CHRONICLES_TLS_CERT`/`CHRONICLES_TLS_KEY` (built-in HTTPS) or put a TLS reverse
proxy in front of `127.0.0.1:8080` and set `CHRONICLES_LISTEN=127.0.0.1:8080`.

### TLS

The server speaks plain HTTP unless a certificate and key are supplied:

```bash
CHRONICLES_TLS_CERT=/etc/chronicles-decree/cert.pem \
CHRONICLES_TLS_KEY=/etc/chronicles-decree/key.pem \
CHRONICLES_LISTEN=0.0.0.0:8443 \
/opt/chronicles-decree/chronicles-server
```

Both files are required together; one alone fails at startup rather than
silently serving HTTP. Session cookies switch to `Secure` automatically (also
behind a proxy that sends `X-Forwarded-Proto: https`). With a reverse proxy that
already terminates TLS, keep the server on plain HTTP bound to loopback.

## Configuration

Flags win over environment variables; environment variables win over the stored
system settings. The systemd unit passes no flags, so
`/etc/chronicles-decree.env` is the normal override point.

| Variable | Meaning |
|---|---|
| `CHRONICLES_DATA` | data directory |
| `CHRONICLES_LISTEN` | HTTP listen address (`host:port`) |
| `CHRONICLES_PORT` | port when `CHRONICLES_LISTEN` is unset |
| `CHRONICLES_WEBUI_ROOT` | built web UI root (default `<exe dir>/webui`) |
| `CHRONICLES_UNIVERSE_ROOT` | universe template root (default `<exe dir>/defaults/universe`) |
| `CHRONICLES_CHARACTER_ROOT` | character template root seeded into each profile (default `<exe dir>/defaults/character`) |
| `CHRONICLES_DEFAULTS` | shipped defaults directory with `defines/` + `configs/` (default `<exe dir>/defaults`) |
| `CHRONICLES_TLS_CERT` / `CHRONICLES_TLS_KEY` | PEM certificate + key; both set serves HTTPS (`-tls-cert`/`-tls-key`) |

`/opt/chronicles-decree/chronicles-server -version` prints the packaged version.

### Shipped config file

Bootstrap values and prompt text live in `defaults/` next to the binary (the
build scripts copy the repo tree there):

| Path | Contents |
|---|---|
| `defaults/configs/app.json` | `app.listen`/`app.port`, the compression companion (`app.companion.*`), and `app.compression.*` |
| `defaults/configs/scroll.json` | `user.scroll.*` budget, grouping, and cache lifecycle |
| `defaults/defines/instructions.json` | prompt inserts (party/universe generation, image textgen) |
| `defaults/defines/formatting.json` | instruction-grouping delimiters and the party post wrap |
| `defaults/universe/`, `defaults/character/` | template cards, scanned as read-only assets |

The files are strict JSONC: an unknown key or wrong type stops startup with the
file and dotted key (for example `configs/app.json: unknown key "app.listn"`).
`defines/` then `configs/` merge into one document (alphabetical within each
directory), and `<data>/defaults/configs/*.json` may override `app.*` and
`user.scroll.*` (see Runtime overrides). The generated key reference with type,
source file, and effective value is
[docs/generated/defaults.md](generated/defaults.md).

#### Listen address

`app.listen` — and `-listen` / `CHRONICLES_LISTEN`, which win — is **one bind
address**, not a network range:

| Value | Effect |
|---|---|
| `127.0.0.1` (default) | loopback only; `app.port` (default `8080`) supplies the port |
| `0.0.0.0` | every IPv4 interface |
| `::` or `[::]` | IPv6, usually dual-stack depending on the OS |
| `:8080` (empty host) | every interface, port in the value |
| `192.168.1.50` | that one LAN address |
| `host:port` | used as-is; the port key/flag is ignored |
| `localhost`, `myhost.lan` | resolved by the OS at bind time |

CIDR blocks (`192.168.0.0/16`, `192.168.1.0/24`) are **not** accepted. A bind
address names one local interface, so a range fails at startup:
`listen tcp: lookup 192.168.0.0/16: no such host`. To limit who can connect,
bind `0.0.0.0` (or a specific LAN IP) and restrict access with the host
firewall, or keep the server on loopback behind a reverse proxy/VPN. Per-API
client-address hints likewise accept a single IP literal, never a range.

Effective address resolution:

1. `-listen` / `CHRONICLES_LISTEN`, used verbatim. It cannot be combined with
   `-port` (startup fails; put the port in the address).
2. Otherwise the host is stored `system.listen` (Settings → System) else
   `app.listen`; the port is `-port` / `CHRONICLES_PORT` else stored
   `system.port` else `app.port`.
3. If that host string already includes a port, it wins over the separate port.

Settings → System writes `App_Core.system_config` (`system.listen`,
`system.port`) and answers `restart_required: true`; `GET /system` reports the
effective address, and the running listener is not reconfigured until restart.

## Operations

```bash
systemctl status chronicles-decree
journalctl -u chronicles-decree -f
systemctl restart chronicles-decree
curl -fsS http://127.0.0.1:8080/healthz
```

### Upgrade

Stop the service, replace `/opt/chronicles-decree` (binary, `defaults/`,
`webui/`, `companion/`) from the new package, keep `/var/lib/chronicles-decree`, start the
service. Schema migrations run on boot; there is no down-migration path, so back
up first.

### Backup / restore

`chronicles-dbtool` ships in the package:

```bash
sudo -u chronicles /opt/chronicles-decree/chronicles-dbtool \
  -data /var/lib/chronicles-decree -out /var/backups/chronicles/$(date +%F)
```

A systemd timer or cron entry works for scheduled backups. The admin UI
(Settings → Backup) also creates snapshots under
`/var/lib/chronicles-decree/backups`, lists/downloads them as zip, and stages a
restore; a staged restore is applied before the next server start, so restart
the service after confirming it. CLI restore remains: stop the service, replace
the data directory, start the service. `dbtool -check` runs integrity checks
without writing a backup.

### Uninstall

```bash
sudo bash /opt/chronicles-decree/packaging/uninstall.sh          # keep data
sudo bash /opt/chronicles-decree/packaging/uninstall.sh --purge  # delete data + user
```

## Troubleshooting

- `journalctl -u chronicles-decree -n 100` for startup errors. The server logs one
  `startup:` line per phase (defaults, databases, model catalog, companion,
  profile manager, routes) with elapsed milliseconds, then
  `listening on ... (startup <duration>)`.
- `curl /healthz` returns 200 when the HTTP layer is up; provider connectivity is
  separate.
- Browser error `SSL_ERROR_RX_RECORD_TOO_LONG` (or
  `ERR_SSL_PROTOCOL_ERROR`) means the page was opened as `https://` on the plain
  HTTP port: the TLS handshake reaches HTTP bytes. Open `http://<host>:<port>`
  instead, or serve HTTPS with `CHRONICLES_TLS_CERT`/`CHRONICLES_TLS_KEY`. The
  startup log prints the exact scheme and URL it serves. A browser that cached
  HSTS for the host keeps forcing https — clear it or use the HTTPS port.
- The compression companion logs `running but not ready: llmlingua is not
  installed` once and keeps running: the server uses its pure-Go heuristic.
  Run the installer built into the binary — no PowerShell policy involved:
  `setup-companion.cmd` (packaged Windows build) or
  `chronicles-server -companion-setup` (`-companion-setup-check` to diagnose,
  `-companion-uv` to let uv download a managed Python). It picks a Python
  3.10-3.12, builds an isolated venv, and verifies the import. A package ships
  the companion source but no venv, so this is a one-time install step per
  package. The startup log names the script and the interpreter it launched; if
  the venv is outside `companion/.venv`, set `app.companion.venv` in
  `<data>/defaults/configs/app.json` (or pin `app.companion.python`).
  `companion/setup.sh` covers Linux/macOS checkouts.
- `ERR_SSL_PROTOCOL_ERROR`, `ERR_EMPTY_RESPONSE`, or `code 400, message Bad
  request version` in the log: those come from opening the **companion port**
  (8099) in a browser. It is the loopback compression sidecar, plain HTTP, with
  no web UI. The companion now answers a TLS handshake with a JSON 400 that
  says so (one warning line, no binary noise). Use the server port — 8080 by
  default, or your `CHRONICLES_TLS_CERT` port.
- No Python at all? `companion\setup-windows.ps1 -Uv` uses uv to download a
  managed Python (no admin), or disable the sidecar
  (`app.companion.autolaunch: false`) and rely on the browser worker/heuristic.
  A remote sidecar can also run under WSL/Docker/another host via
  `user.config.compressor.server.endpoint`. See `companion/README.md`.
- If the service cannot write data, check ownership of
  `/var/lib/chronicles-decree` and the `ReadWritePaths=` entry in the unit.
- The unit hardens the service (`ProtectSystem=strict`, `ProtectHome`,
  `NoNewPrivileges`); custom paths need a drop-in with matching
  `ReadWritePaths=`:
  `systemctl edit chronicles-decree`.
