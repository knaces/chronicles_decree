# Compression companion

Optional LLMLingua-2 sidecar for Chronicles Decree. It serves prompt compression over a loopback HTTP API; the Go server supervises it and leaves turns uncompressed, to be compressed later, while it is absent or not ready.

Most single-user installs do not need it: the browser engine (Settings > Compression) does the same compression with nothing to install. The sidecar is for compressing on the server, for example when the devices that open the UI are weak.

It needs [Node.js](https://nodejs.org) 20 or newer. Set it up once: run `install_companion.cmd` (Windows) or `./install_companion.sh` in the bundle, or use the server binary:

```bash
chronicles-decree -companion-setup
```

- Setup: [docs/setup.md](docs/setup.md)
- Run flags, ports, models, troubleshooting: [docs/operations.md](docs/operations.md)
- Loopback protocol contract: [cdecr_companion](../.chronicles_code/contracts/cdecr_companion.md)
- Server supervision and compression service: [ddecr_companion.1](../.chronicles_code/designs/ddecr_companion.md)

Development checkout (needs `ui/` next to this folder):

```bash
npm ci --ignore-scripts
npm test
npm start
```
