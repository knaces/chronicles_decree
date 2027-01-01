---
id: pdecr_trial
status: active
refs: [server/docs/extensions.md, server/internal/extensions/]
---
# Trial: write and check the design of card extensions

A measure of what this app costs for one real piece of the move. Card extensions are the tracked data cards define (`server/internal/extensions/`); their design is still the document `server/docs/extensions.md`.

- [ ] 1 Write the design of card extensions as ddecr_extensions
  Nested parts: model, ownership, flow, invariants, failure modes, future hooks. Start from server/docs/extensions.md and check every statement against the code. Keep the rule that the store can never touch core data. List the files it covers on refs lines.
  refs: server/docs/extensions.md, server/internal/extensions/
- [ ] 2 List where the document and the code disagree about intended behavior
  Do not adjust the design to the code in those cases, and do not change code. Log each as an issue and tell the user.
- [ ] 3 Replace the document with the design
  Delete server/docs/extensions.md, point its links (readme.md, ddecr_map, ddecr_principles, docs and folder AGENTS.md files) at ddecr_extensions, then mark the design verified.
  refs: ddecr_map, ddecr_principles
