# scroll tripwires

- Contributor order is the KV-cache contract: static -> scroll -> transient -> volatile; never sort.
- Add a new block source as one contributor in `rebuildContributors`; update the order test.
- Hard budgets (INSTRUCT/CT/MRT/LB) subtract before history; `ignore_budget` lore never trims.
- Rebuild only on unbuilt/dirty, idle gap, turn cadence, or `total+pending > MCW`.
- Engine key is chat + provider identity + surface + effective grouping; a prefix change invalidates `previous_response_id`.
- Managers publish after commit; lore edits append, and broader edits (incl. `notify.KindConnections`) invalidate every open engine.
- The engine is read-only: never write chat rows or compressed text from `scroll`.
- Specialized party/universe/image calls never store a main cache id.
