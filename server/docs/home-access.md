# Home access: HTTPS for other devices

**Purpose.** Open the app from a phone, tablet, or another computer over an address browsers trust, without a separate proxy, a certificate to install, or a port opened to the internet. Optional; the plain HTTP listener never depends on it.

## Two ways

| Way | Name and certificate | Reaches |
|---|---|---|
| Own name | DuckDNS, Cloudflare, or deSEC name; Let's Encrypt certificate; own HTTPS listener | home network, Tailscale, or another address the user names |
| Tailscale button | `*.ts.net` name and certificate from Tailscale Serve, proxied to the plain listener | devices signed in to the user's Tailscale |

- The name is public DNS holding a private address, so devices need no DNS setup of their own. The certificate is proven with a DNS record (DNS-01), so Let's Encrypt never connects to this computer.
- Providers stay few: DuckDNS for people without a domain, Cloudflare for people with one, deSEC as the non-commercial choice for an own domain (its free `dedyn.io` names take no sign-ups). A new provider is one entry in `dns.go` plus its texts in the UI.

## Ownership

| Concern | Owner |
|---|---|
| Settings row `home_access`, tokens (system `secret`, key file `App_Core.secret.key`) | `homeaccess.Manager`, only writer |
| DNS record, certificate, HTTPS listener, Tailscale Serve switch | `homeaccess.Manager` |
| Certificates and their keys | CertMagic, in `<data>/https/` |
| Requests on the HTTPS listener | the same handler and limits as the plain listener |
| Routes `/admin/home-access*` | admin only; `home_access_changed` audit event |

## Flow

- Turn on: validate -> take the port -> look at the existing record -> write the record -> save -> get the certificate in the background. A refused step changes nothing that was running.
- Every minute the address is read again; a changed address moves the listener and updates the record. A certificate is stored, reused at restart, and renewed by itself.
- The name is looked up on this network and in public DNS, which tells "not there yet" (`waiting`) from "the router hides private addresses" (`blocked`, DNS rebinding protection).
- `CHRONICLES_ACME_DIRECTORY` replaces Let's Encrypt with another ACME directory, such as its staging one, for trials.

## Invariants

- Plain HTTP keeps its address, port, and behavior whatever happens here.
- The listener binds the chosen address only. All addresses are used only when the user names an address this machine does not have (a container or a forwarding host).
- Without an account password, devices in the home network and the user's Tailscale are signed in by themselves, and the page warns about it ([security](security.md)).
- A name that points somewhere else is replaced only after the user confirms (409 with `current.address`, then `replace`).
- Tokens are write-only: never returned, never logged, and removed from provider errors. Saving one provider drops the tokens of the others.
- Tailscale Serve never replaces another program's page, and only the app's own Serve entry is turned off. Loopback counts as a trusted proxy only while it is on.
- The UI says that certificate names are published in public logs.

## Failure modes

- Port in use, wrong token, unknown zone -> error on save that names the fix.
- No certificate (DNS or Let's Encrypt refuses) -> state `certificate` with the reason; CertMagic retries with growing pauses. A valid stored certificate stays in use while renewal fails.
- No address for the mode (network off, Tailscale off) -> state `problem`; the next minute tries again.
- Name blocked by the router -> the UI names the fix: allow the name in the router, or use Tailscale.
- Tailscale missing, signed out, or waiting for consent -> its own state with the link to follow.

## Future hooks

- IPv6 addresses; more providers; DNS-PERSIST-01, once Let's Encrypt offers it, would let a certificate renew without a stored token.
