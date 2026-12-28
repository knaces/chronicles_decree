// Feature-neutral structural contracts between config-form components and the
// domain form controllers that drive them. Keeps the shared shell/field/control
// components independent of profile or system config domains.

import type { NumberPick } from '@/shared/number-picks';
import type { UnitKind } from '@/shared/units';

export interface ConfigFieldSeed {
  readonly status?: unknown;
}

/** Read-only field frame bindings (stored/seed/effective/error display). */
export interface ConfigFieldController {
  readonly saving: boolean;
  hasStoredLeaf(path: string): boolean;
  /** True whenever a draft leaf is present at the path: any authored leaf
   * is an override revertible to the inherited effective value, even when
   * it equals that value. Rows without a draft leaf return false; after a
   * reset clears the draft leaf this returns false again. */
  canResetField(path: string): boolean;
  seedFor(path: string): ConfigFieldSeed | null;
  effectiveSummary(path: string): string;
  fieldError(path: string): string;
}

export interface ConfigControlOption {
  label: string;
  value: string;
  /** Other saved values that mean this option. */
  also?: readonly string[];
}

/** Control definition subset consumed by ConfigFieldControl. */
export interface ConfigControlDef {
  path: string;
  label: string;
  control: string;
  options?: readonly ConfigControlOption[];
  /** A select that only turns something on or off, shown as a switch. */
  toggle?: { on: string; off: string };
  /** A select of few options shown as buttons. */
  quick?: boolean;
  /** The text in force stands in the field to be edited, not as a placeholder. */
  prefill?: boolean;
  /** Shown and entered in a fitting unit; stored in seconds or bytes. */
  unit?: UnitKind;
  /** Common values offered under a number field. */
  picks?: readonly NumberPick[];
}

/** Draft leaf read/write bindings consumed by ConfigFieldControl. */
export interface ConfigControlController {
  readonly saving: boolean;
  readonly syncToken: number;
  leafValue(path: string): unknown;
  effectiveValue(path: string): unknown;
  setField(path: string, value: unknown): void;
  setLocalErrors(key: string, errors: readonly string[]): void;
}
