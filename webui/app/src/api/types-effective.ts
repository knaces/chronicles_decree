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
  /** Shipped defaults behind the layers (absent on older servers). */
  defaults?: { party?: PartySettings };
  scroll: ScrollSettings;
  compression: EffectiveCompression;
  seeds: SeedStatus[];
}
