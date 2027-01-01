# Docker server

**Purpose.** Run the app on an always-on Linux machine (x86-64) and use it from browsers on other devices. Needs Docker Engine 25 or newer with the compose plugin. No image is published yet, so the server builds it from a release bundle.

Run every `docker compose` command from this folder on the server.

## Install

1. On the computer with the source, build the bundle: `scripts/build.ps1 -Target linux-amd64` (or `scripts/build.sh --target linux-amd64`).
2. Copy `dist/linux-amd64/` and `packaging/container/` to one folder on the server, keeping both paths.
3. In `packaging/container/`, write a `.env` file with the settings to change (below), then start:

```
docker compose up -d --build --wait
docker compose logs chronicles | grep setup_code
```

4. Open `http://<server address>:8080` from any device and create the admin with that `setup_code`. Choose a password too: without one, every device in your network gets in. The code changes at each start and is useless once an account exists.

| `.env` setting | Default | Use |
|---|---|---|
| `CHRONICLES_VERSION` | `local` | image tag; set it to the text in `dist/linux-amd64/VERSION` with `+` written as `-`, so the previous image stays for going back |
| `HTTP_PORT` | `8080` | port on the server; `127.0.0.1:8080` keeps it to the server itself |
| `HTTPS_PORT` | `8443` | HTTPS port, same number in the app; above 1023 |
| `TZ` | `UTC` | time zone, such as `Europe/Paris`; daily picture limits start over at its midnight |
| `TRUSTED_PROXIES` | none | address or range of a reverse proxy in front |

## HTTPS at home

- Built in: Server > Other devices, choose "Another address", enter the server's home address and the `HTTPS_PORT` number ([home access (ddecr_access.21)](../../.chronicles_code/designs/ddecr_access.md)). The Tailscale button does not work in a container.
- With a reverse proxy already on the server: point it at the HTTP port and set `TRUSTED_PROXIES` to the address the app sees it from (its Docker network range). Leave "Other devices" off.

## Model and picture programs

- On another computer: use its home address, such as `http://192.168.1.20:11434/v1`. The program must accept network connections. `localhost` means the container itself.
- "The computer I'm using" needs the real address of the device. Settings > Account shows it beside the current session ("From ..."). When that is a Docker address (usually `172.`), Docker hides it: common with rootless Docker, IPv6, and a proxy missing from `TRUSTED_PROXIES`. Use the computer's fixed home address in the API instead.

## Data and backup

- Everything is in the volume `chronicles-data`: chats, pictures, settings, keys, certificates. `docker compose down` keeps it; `down -v` deletes it.
- Backups made in the app (Server > Backup) are in the same volume. For a copy outside it:

```
docker compose stop
docker compose run --rm --user root -v "$PWD:/backup" --entrypoint tar chronicles czf /backup/chronicles-backup.tar.gz -C /var/lib/chronicles .
docker compose up -d --wait
```

The file holds the encryption keys next to the encrypted API keys, so keep it private. Move it away before the next backup, which replaces it.

Restore (replaces all data in the volume):

```
docker compose stop
docker compose run --rm --user root -v "$PWD:/backup" --entrypoint sh chronicles -c 'tar tzf /backup/chronicles-backup.tar.gz >/dev/null && find /var/lib/chronicles -mindepth 1 -delete && tar xzf /backup/chronicles-backup.tar.gz -C /var/lib/chronicles'
docker compose up -d --wait
```

## Your own interface

[Make your own interface](../../docs/own-ui.md) explains how to build one. Put the built files in a folder beside `compose.yaml`, here `my-ui`, and add this line under `volumes:` of the service, below `data:`:

```yaml
      - ./my-ui:/opt/chronicles/themes/my-ui:ro
```

Then run `docker compose up -d` and choose it in Settings > Appearance.

## Update

1. Wait for running replies: a restart cuts them off. Everyone signs in again afterwards.
2. Back up as above. An older version may refuse data that a newer one has opened.
3. Replace `dist/linux-amd64/` and `packaging/container/` (keep `.env`), set the new `CHRONICLES_VERSION`, and run `docker compose up -d --build --wait`.

To go back: set the old `CHRONICLES_VERSION`, restore the backup, and start without `--build`.
