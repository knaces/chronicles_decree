# Packaging

Installer, container, and release assets. Consumes project build outputs (server binary, themes folder, defaults, companion) assembled by root scripts and stamps `dist/` artifacts.

- `VERSION` and `-version` output must match the build tag.
- Packaging does not define product rules; server/UI docs own behavior.
