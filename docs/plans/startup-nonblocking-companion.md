# Non-blocking compressor/companion startup (D-163) - issue capture

Status: RECORDED ONLY. Exploration pending; no design locked, no phase authorized.

## Reported issue (2026-12-08)

- Startup must not wait on the compressor. It adds avoidable boot delay for an optional companion server that does not need to be immediately available, only eventually, with an admin notification.
- Add an admin UI message plus a control interface for when the companion server has problems.

## Current state (docs-verified, code unverified)

- Companion settings namespace exists: `app.companion.*` (`docs/subsystems/configuration-owners.md:33`).
- The compressor is treated as a sidecar with its own lifecycle: `docs/plans/tts.md:21-22` proposes the same shape for Piper.
- Scroll/compression degrades to a Go heuristic when the health probe fails; probe result cached ~30s (`docs/subsystems/prompting-scroll.md:80`, `:25`).
- Companion bundling is a separate deferred item (`D-087`, `docs/plans/packaging.md`); this item is about boot ordering and visibility, not packaging.

## Open questions (all unverified)

- Where in boot order the compressor start sits today: process spawn, health probe, or model warm-up load, and which of those blocks. Is the whole process blocked, or only the first request?
- Current timeout, retry, and failure mode: does a failed companion start abort boot, log-and-continue, or hang until timeout?
- What is genuinely optional: which features hard-fail without the compressor versus degrade to the Go heuristic? Is degradation currently silent to the user and the admin?
- Notification channel: existing toast/banner/status surface versus a new persistent status panel; single-user mode has no admin, so what does it show instead?
- Does the admin control surface overlap `D-168` (admin controls UI) and should they be one panel?
- Restart/retry semantics for the companion from the UI: spawn again, reload only, or force-stop then spawn.

## Constraints (captured, not authorized)

- Boot must reach a serving state without the companion; the companion becoming ready must be additive.
- Degraded mode must be explicit in the UI, not inferred from odd compression output.
- No new duplicated "is the companion healthy" state owner; reuse the existing probe result.

## Acceptance sketch (draft)

- Cold start serves HTTP before the companion is ready, with a visible admin status.
- Companion failure never blocks chat; the UI states degraded compression and offers retry.
- One status owner drives both the banner and the admin control panel.

## Next step (exploration brief)

- Boot sequence owner in `server/` (main wiring, sidecar start, health probe), plus every caller that assumes the companion is present.
- Existing probe/health cache and its 30s TTL; current failure logging.
- Enumerate the UI surfaces that already show server/connection health.
