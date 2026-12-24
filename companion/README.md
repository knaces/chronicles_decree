# Compression companion

Optional Python LLMLingua-2 sidecar for Chronicles Decree. It serves prompt compression over a loopback HTTP API; the Go server supervises it and leaves turns uncompressed, to be compressed later, while it is absent or not ready.

- Environment setup: [docs/setup.md](docs/setup.md)
- Run flags, ports, models, troubleshooting: [docs/operations.md](docs/operations.md)
- Loopback protocol contract: [docs/protocol.md](docs/protocol.md)
- Server supervision and compression service: [../server/docs/companion.md](../server/docs/companion.md)

Quick start (development checkout):

```bash
python -m venv .venv
pip install -r requirements.txt
python compressor_server.py --host 127.0.0.1 --port 8099
```
