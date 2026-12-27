# Problem report

Purpose: let a user hand over what is needed to investigate a failure, to a person or an LLM, without giving away who they are or what they write. It is made by hand from what is already recorded.

## Ownership

- `internal/report` writes the text and removes what is private (`redact.go`). It is the only place that decides what may stay.
- `internal/httpapi/report_routes.go` gathers the input: the recorded calls ([usage.md](usage.md)), the connection and API, and every key, address and name that must not appear.
- The client shows the report, lets the user edit it, and copies or saves it.

## Guarantees

- Nothing is stored or sent. `POST /report` answers the user who asked and has no other effect.
- What it is about: one recorded call (`call_id`), the newest calls of a job (`job_id`), the last call of a chat if it failed (`chat_id` alone, for a reply that failed before it began), or a connection or API alone. `problem` is the message the user saw.
- It holds the app version, the systems, the settings of the connection, and per call the model, result, timing, tokens, error and request.
- **Always left out**, also with texts included: keys and header values, addresses of the user's own (known services keep theirs), account and connection names, email addresses, and file paths except the file's name. Pictures and files show as their kind and size.
- **Left out unless the user includes texts** (`include_texts`): every text of a request, shown by its length, and the names of the chat, its characters and universes.
- Unknown means private: a text stays only if its field is on the list of technical fields. A new field of a provider or a workflow is therefore hidden until it is added there. This covers the prompts in a ComfyUI workflow.
- Error texts stay readable. What they repeat from the request, long quotes and story names are removed.
- The report says when a request or error text had expired, or when no call is recorded.

## Failure

- A stored key that cannot be read fails the report, since it could not be looked for.
- Redaction cannot know everything a program writes into an error, so the client shows the report before it can be copied or saved.

## Not in it

Log lines, traffic of picture programs beyond the request, and the program's own version. They belong to the debugging mode in the [backlog](../../docs/plans/backlog.md).
