import type { HistoryConfig } from "./types-chat";
import type { ImageSettings } from "./types-image";
import type { PartySettings } from "./types-party";
import type { ScrollSettings, SeedStatus } from "./types-settings";

/** Derived compression topic returned by the server. */
export interface EffectiveCompression {
  level: string;
  keep_rate: number;
}

/**
 * Profile-level effective values plus seed provenance (GET /profile/effective).
 *
 * Editors render these instead of shipping their own copies of the defaults:
 * the server resolves through the same layers the request path uses, so a
 * displayed value cannot drift from a generated one.
 */
export interface EffectiveConfig {
  image: ImageSettings;
  history: HistoryConfig;
  party: PartySettings;
  /**
   * Resolved values behind the editors: `party` is the built-in baseline,
   * `image` is the profile image layer before connection customization
   * (absent on older servers).
   */
  defaults?: { party?: PartySettings; image?: ImageSettings };
  scroll: ScrollSettings;
  compression: EffectiveCompression;
  seeds: SeedStatus[];
}
