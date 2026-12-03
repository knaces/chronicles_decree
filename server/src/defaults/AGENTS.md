# defaults tripwires

- `defaults/defines` is prompt text; `defaults/configs` is runtime settings. Do not mix them.
- Shipped files are strict: an unknown key or type fails startup with file + dotted key.
- `LoadWithOverride` may add only `app.*`, `connection.*`, and `user.scroll.*`; defines are shipped-only.
- There is no Go fallback copy of shipped text; a missing path is an error.
- Profile seeds materialize values with provenance; unknown guided templates fail startup.
- Do not read defaults at request time or copy shipped values into client state as defaults.
- Change a default in `defaults/`, not in a manager constant or a UI placeholder.
- Regenerate `docs/generated/defaults.md` after a shipped key change.
