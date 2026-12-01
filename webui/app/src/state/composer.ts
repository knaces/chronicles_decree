// Composer preferences: whether stopping an active generation asks first.
import { createPreferenceStore } from "./preference-store";

export interface ComposerPrefs {
  /** Confirm before Stop / Stop & Send cancels the active job. */
  confirm_cancel: boolean;
}

const defaults: ComposerPrefs = { confirm_cancel: true };

/** `user.config.composer` with a localStorage offline mirror. */
export const composerPrefs = createPreferenceStore<ComposerPrefs>({
  key: "chronicles.composer",
  domain: "composer",
  defaults,
  normalize(raw) {
    const value = (raw ?? {}) as Record<string, unknown>;
    return {
      confirm_cancel:
        typeof value.confirm_cancel === "boolean"
          ? value.confirm_cancel
          : defaults.confirm_cancel,
    };
  },
});
