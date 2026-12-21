# Issue: browser-side compression (LLMLingua-2)

**Status:** open issue, unscheduled. Browser-side LLMLingua-2 compression is required depending on setup (e.g. mini-PC server); no design contract or plan is frozen, and existing server-only/sole-writer/lease wording is not binding.

**Problem.** Compression must be able to run in the user's browser with LLMLingua-2 quality; heuristic-only browser compression is not parity. Current code has no browser worker and only server-side compression fields/lease/write routes.

**Open items (evaluate before planning):**

- What contract/API/UI surface is needed (profile browser knobs, lease/write routes, settings, status, policy/caps, mock parity, docs).
- Browser LLMLingua-2 runtime and model (verified ONNX export/model, WebGPU/WASM, quantization, chunking/overlap, forced tokens, download/cache/health).
- Engine selection and server/browser coordination depending on setup; lease/CAS semantics are implementation details to design, not doctrine.
- Manual force-regenerate compression per turn, and turn info (summary/compression/metadata); ties into the Chat RP turn UI issue in [chat-turn-ui.md](chat-turn-ui.md).
- Docs/backlog/dropped references that still describe server-only compression as a settled drop.

No design decisions or phases are frozen here; evaluate the problem and the other open issues together before any plan.
