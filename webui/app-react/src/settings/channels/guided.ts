// Guided-template channel (ui-editor-shell.md 9.2.3). `GET /guided` returns the
// effective guide per scope; the writer stores one profile override per scope
// (`PUT /guided/{kind}` accepts a blank field, which means "inherit the seeded
// value"). Unconditional: token `""`, no conflict UI.
//
// Reset is NOT a writer rule: `DELETE /guided/{kind}` is a command the page runs
// and then reloads this channel, so a successful reset lands on freshly loaded
// values and a clean baseline. The writer's echo keeps a blank field blank (the
// stored override) while a non-blank field takes the server value, so saving a
// blank edit cannot leave a phantom diff against the inherited seeded text.

import { apiJSON } from "../../api/http";
import type { DraftChannel } from "../../editor/draft-controller";

/** One editable guide: prose template plus the JSON schema for its output. */
export interface GuidedScope {
  template: string;
  schema: string;
}

/** Kind -> guide. `guidedScopeView.custom` is server display info, not a field. */
export type GuidedGuides = Record<string, GuidedScope>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `{ catalog, scopes: [{ kind, template, schema, custom }] }` -> kind map. */
function readGuides(body: unknown): GuidedGuides {
  const scopes = isRecord(body) && Array.isArray(body.scopes) ? body.scopes : [];
  const guides: GuidedGuides = {};
  for (const item of scopes) {
    if (!isRecord(item) || typeof item.kind !== "string" || item.kind === "") continue;
    guides[item.kind] = {
      template: typeof item.template === "string" ? item.template : "",
      schema: typeof item.schema === "string" ? item.schema : "",
    };
  }
  return guides;
}

/**
 * A blank field is a stored "inherit"; the effective read fills it from the
 * seeded guide. Keep the request's blank field as the echo, take the server
 * value otherwise, so the baseline is the stored leaves and a blank save is
 * clean.
 */
function echoScope(request: GuidedScope, effective: GuidedScope | undefined): GuidedScope {
  const server = effective ?? request;
  return {
    template: request.template.trim() === "" ? request.template : server.template,
    schema: request.schema.trim() === "" ? request.schema : server.schema,
  };
}

/**
 * A non-blank schema must be JSON; blank means inherit. The same parser the
 * server runs is the browser's, so an invalid override is refused before the
 * write instead of surfacing as a server error.
 */
function invalidSchema(schema: string): boolean {
  if (schema.trim() === "") return false;
  try {
    JSON.parse(schema);
    return false;
  } catch {
    return true;
  }
}

export function createGuidedChannel(): DraftChannel<GuidedGuides> {
  return {
    id: "guided",
    async load() {
      return { value: readGuides(await apiJSON<unknown>("/guided")), token: "" };
    },
    async writer(next) {
      // PUT both fields exactly as given for every scope; the server stores the
      // override and only the reset command issues DELETE.
      for (const [kind, scope] of Object.entries(next)) {
        await apiJSON<unknown>(`/guided/${encodeURIComponent(kind)}`, {
          method: "PUT",
          body: { template: scope.template, schema: scope.schema },
        });
      }
      const effective = readGuides(await apiJSON<unknown>("/guided"));
      const value: GuidedGuides = {};
      for (const [kind, scope] of Object.entries(next)) {
        value[kind] = echoScope(scope, effective[kind]);
      }
      return { value, token: "" };
    },
    validate(next) {
      const errors: Record<string, string> = {};
      for (const [kind, scope] of Object.entries(next)) {
        if (invalidSchema(scope.schema)) errors[`${kind}.schema`] = "Invalid JSON";
      }
      return Object.keys(errors).length > 0 ? errors : null;
    },
  };
}
