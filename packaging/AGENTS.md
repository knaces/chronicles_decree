# Packaging

Installer, container, and release assets. Consumes `dist/<os>-<arch>/` bundles assembled by root `scripts/build.*`; packaging defines no product rules (server/UI docs own behavior).

- `notices/`: license texts of parts whose package carries none; `scripts/notices.mjs` adds them to a bundle.
- `linux/` overlay (`install.sh`, `chronicles.service`) is copied into `dist/linux-amd64/`; `container/` holds Dockerfile + entrypoint; `archive.{ps1,sh}` wrap bundles into `dist/` archives.
- `VERSION` and `-version` output must match; installer, entrypoint, and archive checks fail loud on mismatch or missing bundle inputs.
- Commands, inputs/outputs, env/flags precedence: [README.md](README.md). Design contract: [ddecr_architecture.10](../.chronicles_code/designs/ddecr_architecture.md).
