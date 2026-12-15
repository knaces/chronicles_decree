// The Appearance channel (ui-editor-shell.md 9.2.3/9.2.4, A-11/A-17).
//
// One conditional writer for the `theme/active` row: the envelope is loaded at
// the row's integer `revision`, written through `putThemeEnvelope` against that
// revision, and mirrored back into the row store so the provider repaints from
// server truth. A `UiStateConflictError` propagates unchanged and becomes a
// `DraftConflict` in `editor/conflict.tsx`; nothing here compares revisions.
//
// The runtime preview is the page's job (`design/theme-preview.ts`); this module
// never touches it, so Discard/unmount can always clear it without a write.

import type { RowStore } from "../../host/ui-state-row";
import type { UIStateClient } from "../../host/ui-state-client";
import type { DraftChannel } from "../../editor/draft-controller";
import { putThemeEnvelope } from "../../design/theme-commit";
import { createThemeEnvelope, resolveThemeEnvelope } from "../../design/ui-config";
import type { ThemeEnvelope } from "../../design/ui-config";

export interface ThemeChannelOptions {
  client: UIStateClient;
  /** The `theme/active` row store; its revision seeds a missing row. */
  store: RowStore;
}

/** The one conditional P4A channel. */
export function createThemeChannel({
  client,
  store,
}: ThemeChannelOptions): DraftChannel<ThemeEnvelope> {
  return {
    id: "appearance",
    async load() {
      const row = await client.get("theme", "active");
      const state = store.getState();
      const raw = row ? row.value : state.value;
      const revision = row ? row.revision : state.revision;
      return {
        value: resolveThemeEnvelope(raw ?? createThemeEnvelope()).envelope,
        token: String(revision),
      };
    },
    async writer(next, token, opts) {
      const parsed = Number.parseInt(token, 10);
      const revision = Number.isFinite(parsed) ? parsed : 0;
      const result = await putThemeEnvelope({
        client,
        envelope: next,
        revision,
        overwrite: opts.overwrite,
      });
      store.applyRemote(result.row);
      return {
        value: resolveThemeEnvelope(result.value).envelope,
        token: String(result.revision),
      };
    },
  };
}
