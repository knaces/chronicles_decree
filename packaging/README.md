# Chronicles Decree — Linux deployment

This folder ships with the Linux package produced by `scripts/build.sh`
(or `scripts/build.ps1 -Target linux-amd64`). It contains a static binary, the
web UI, templates, a systemd unit, and install/uninstall scripts.

## CachyOS / Arch quick start

Build on the mini PC (or copy a package built elsewhere):

```bash
sudo pacman -S --needed go nodejs npm   # build dependencies only
git clone <repo> && cd chronicles_decree
./scripts/build.sh --target linux-amd64 --tar
tar -xzf builds/chronicles-decree-linux-amd64.tar.gz -C /tmp
sudo bash /tmp/linux-amd64/packaging/install.sh
```

A cross-built tarball from Windows stores mode 0666; the installer sets the
binary modes itself. Add `chmod +x` only if you want to run the binary directly
from the extracted folder.

Cross-build from Windows instead (no Linux toolchain needed):

```powershell
.\scripts\build.ps1 -Target linux-amd64 -Tar
# copy builds\chronicles-decree-linux-amd64.tar.gz to the mini PC
```

The binary is pure Go (`CGO_ENABLED=0`), so the target needs no Go, Node, or
SQLite libraries at runtime.

## What the installer does

- creates the `chronicles` system user
- installs to `/opt/chronicles-decree` (binary, `templates/`, `webui/`)
- creates `/var/lib/chronicles-decree` (mode 0700, owned by the service user)
- writes `/etc/chronicles-decree.env` (`CHRONICLES_DATA`, `CHRONICLES_LISTEN`)
- installs and enables `chronicles-decree.service`, then starts it
- waits for `GET /healthz`

Options: `--prefix`, `--data`, `--user`, `--listen`, `--no-start`.
Uninstall with `sudo bash packaging/uninstall.sh` (`--purge` also deletes data).

## First-run setup

Setup is **loopback-only**. From your workstation:

```bash
ssh -L 8080:127.0.0.1:8080 <you>@<mini-pc>
# open http://127.0.0.1:8080
```

After setup, LAN access works through `CHRONICLES_LISTEN=0.0.0.0:8080` (the
default). Open the port in your firewall if needed. For internet exposure put a
TLS reverse proxy in front of `127.0.0.1:8080` and set
`CHRONICLES_LISTEN=127.0.0.1:8080`.

## Operations

```bash
systemctl status chronicles-decree
journalctl -u chronicles-decree -f
systemctl restart chronicles-decree
```

Upgrade: stop the service, unpack the new package over `/opt/chronicles-decree`,
keep `/var/lib/chronicles-decree`, then start it again. Schema migrations run on
boot.

Backups (no Go required; `chronicles-dbtool` ships in the package):

```bash
sudo -u chronicles /opt/chronicles-decree/chronicles-dbtool \
  -data /var/lib/chronicles-decree -out /var/backups/chronicles/$(date +%F)
```

Restore: stop the service, replace the data directory from the backup, start the
service.

## Configuration

| Variable | Meaning |
|---|---|
| `CHRONICLES_DATA` | data directory |
| `CHRONICLES_LISTEN` | HTTP listen address (`host:port`) |
| `CHRONICLES_PORT` | port when `CHRONICLES_LISTEN` is unset |
| `CHRONICLES_WEBUI_ROOT` | built web UI root (default `<exe dir>/webui`) |
| `CHRONICLES_UNIVERSE_ROOT` | universe template root (default `<exe dir>/defaults/universe`) |
| `CHRONICLES_DEFAULTS` | defaults directory with `defines/` + `configs/` (default `<exe dir>/defaults`) |

Flags win over environment variables; environment variables win over the stored
system settings.

`/opt/chronicles-decree/chronicles-server -version` prints the packaged build
version.
