# Actions and extensions

Open work for D-052, D-056, and D-111. Owners: `server/src/action/`, `server/src/chat/actions.go`, `server/src/chat/commands.go`, `server/src/regex/`, and `server/src/chat/regex_commands.go`.

## D-052 - action framework remainder

- The registry, `action.Run`, `/db`, `/lastreply`, command-context macros, the two-section rule model, and the perimeter gate exist.
- Open: the Risor scripting seam and new action handlers.
- New actions (expressions, trackers, guided generation) add entries in `chat/actions.go`.

## D-056 - character expressions

- Parse an expression trigger from the model and select a tagged gallery image.
- The framework is ready via entity image tags; the parser/instruction should use D-052.
- Low priority until expressions are requested after the tagged image gallery ships.

## D-111 - `/db ext` table

- Add namespaced chat extension rows (`namespace`, `key`, `value_json`, `updated_at`).
- Add size caps, namespace schemas, and an explicit prompt-exposure opt-in.
- The `/db` command registry is shaped to add this as one target; the summary slice exists.
- A tracker or model-written extension data cannot be expressed by lorebook entries or summaries today.
