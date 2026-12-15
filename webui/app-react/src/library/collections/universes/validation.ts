// Universe draft validation (ui-collections-guided.md 6.7; Lit
// `universe-editor.ts save` + `state/universe-form.ts`). One pure function the
// channel's `validate` uses, so Save and Review agree. Field keys are dotted
// subpaths of the card (`lorebook.<name>.description`); an empty key is a
// card-level message the editor shows inline.

import type { UniverseCard } from "../../../api/entities";
import { validateCardNames } from "./payload";
import { validateRegexRules } from "./regex-rules";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Non-null field errors block the write. `existing` keeps the canonical server
 * name mandatory but never rebuilds or trims its identity prefix.
 */
export function validateUniverseDraft(
  value: unknown,
  opts: { existing: boolean },
): Record<string, string> | null {
  if (!isRecord(value)) return { "": "the universe draft is missing" };
  const card = value as unknown as UniverseCard;
  const errors: Record<string, string> = {};

  if (card.name.trim() === "") {
    errors.name = opts.existing ? "the universe has no stored name" : "universe name is required";
  }

  const names = validateCardNames(
    card.instructions ?? [],
    card.post_instructions ?? [],
    card.scenarios ?? [],
  );
  if (names) errors[""] = names;

  for (const [entryName, spec] of Object.entries(card.lorebook ?? {})) {
    if (!spec.description?.trim()) {
      errors[`lorebook.${entryName}.description`] = `lorebook entry ${entryName}: description is required`;
    }
    if (
      spec.probability !== undefined &&
      (spec.probability < 0 || spec.probability > 100)
    ) {
      errors[`lorebook.${entryName}.probability`] = `lorebook entry ${entryName}: probability must be 0..100`;
    }
  }

  const regexError = validateRegexRules(card.regex ?? {});
  if (regexError !== "") errors[""] = regexError;

  return Object.keys(errors).length > 0 ? errors : null;
}

/** The inline Test result: the same validation, phrased for a status line. */
export function universeTestResult(
  value: UniverseCard,
  opts: { existing: boolean },
): string {
  const errors = validateUniverseDraft(value, opts);
  if (!errors) {
    const instructions = value.instructions?.length ?? 0;
    const scenarios = value.scenarios?.length ?? 0;
    return `Valid card: ${instructions} instruction${instructions === 1 ? "" : "s"}, ${scenarios} scenario${
      scenarios === 1 ? "" : "s"
    }.`;
  }
  return Object.values(errors).join(" ");
}
