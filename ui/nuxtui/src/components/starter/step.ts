/** What a step of the guided start tells the window around it. */
export interface StarterStep {
  /** The main button: what it does now. */
  label: string;
  busy: boolean;
  /** Why the main button waits; empty when it can be used. */
  blocked: string;
  /** Holds input that is not saved. */
  typed: boolean;
  /** The way on without finishing; empty where the step offers one itself. */
  skip: string;
  /** Does what the button says; true when the step is finished. */
  submit: () => Promise<boolean>;
}

/** A name no other record has: "Name", "Name 2". */
export function freeName(name: string, taken: readonly string[]): string {
  let next = name;
  for (let n = 2; taken.includes(next); n += 1) next = `${name} ${n}`;
  return next;
}
