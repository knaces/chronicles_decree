# Nuxt UI vendor-first remediation

Status: S1-S8 implemented; retirement audit, static gates and browser smoke are recorded in the roadmap. Rendered acceptance is partly closed; the remaining S7c/S8 visual items are manual. This is a layout/presentation refactor of the existing Vite Vue SPA, not a UI rewrite, a Nuxt framework migration, or a new multi-window system.

## Purpose and entry points

- [Pass 1: dependency-ordered software design](ui-vendor-layout-design.md) - target ownership, component/API selections, boundaries, exceptions and feature-level composition.
- [Pass 2: implementation roadmap](ui-vendor-layout-roadmap.md) - bounded migration slices, dependencies, concrete exit gates and current entry point.
- Inputs: [review triage](../reviews/2026-12-21-review-triage.md), [UI review](../reviews/2026-12-21-ui-design-review.md), [shell UX plan](ui-shell-ux.md), [UI design system](../../ui/nuxtui/docs/design-system.md), [surface composition](../../ui/nuxtui/docs/surface-composition.md), [installed component index](../../ui/nuxtui/docs/nuxtui.md).

## Planning gate

Every implementation slice names the installed vendor components, relevant props/slots/composables, displaced mechanism and remaining app-owned invariant. Inspect source/declarations, not component names alone. Do not create a generic base for hypothetical future uses; use direct composition first, extract only a proven shared contract. Prototype only uncertain seams in the first consuming slice; no dependent migration until the seam passes its gate.

The existing functional spec and surface registry remain behavioral authority. The target design specifies layout changes; update the affected owning design pages before each code slice, removing conflicting wrapper prescriptions rather than documenting another parallel layout system. Keep API, stores, sync, narrative actions, and routes unchanged unless a separately approved contract defect requires work.

## Decisions

- Ordinary pages and browser popouts share vendor page composition; surface content is reusable, host chrome is not universal.
- Prefer USplitter for in-page master/detail and desktop chat rails; keep existing width ownership, disable vendor autosave, verify mixed units/accessibility in first consumers.
- Keep ChatTimeline as the scroll/virtualization owner. Use UChatMessage/UChatPrompt/UChatReasoning where applicable; do not adopt the vendor message queue or AI SDK.
- Keep proven vendor-backed implementations (settings fields, composer and messages, drawers, menus); migrate only identified presentation duplication.
- No planned feature additions, panel-local free arrangement, window geometry management, or broad redesign of sync or chat semantics.

Next: finish S8 rendered acceptance. See the roadmap for the remaining gate items.
