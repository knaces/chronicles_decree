// Universe guided insertion (ui-collections-guided.md 5.4, 6.7, 9.4). The
// guided window only generates; `apply` writes the accepted result into the host
// universe draft and marks the paths it touched. It never writes the server and
// never creates a second draft. Save/Discard clears the marks (`clearGuided`).
//
// Scenario names are validated with the engine's `scenarioNameError`; a rejected
// name throws so the window keeps the request card open with the message.

import { useEffect, useRef } from "react";
import type { GuidedKind, GuidedContext, GuidedResult } from "../../../guided/types";
import { registerGuidedHost } from "../../../guided/hosts";
import { markGuided } from "../../../guided/origin";
import { cloneScenario } from "../../../guided/engine/sources";
import { scenarioNameError } from "../../../guided/engine/validate";
import type { UniverseCard, UniverseScenario } from "../../../api/entities";
import { confirm } from "../../../shell/dialogs";
import type { DraftController } from "../../../editor/draft-controller";
import { allScopes } from "./scope";

/** One host draft the guided window inserts into; functions read it live. */
export interface UniverseGuidedTarget {
  surfaceId: string;
  channelId: string;
  draft: DraftController;
  /** The live draft card; read at apply time so prior results are included. */
  card(): UniverseCard;
  /** The scenario a greeting launch targeted, or -1. */
  selectedScenario(): number;
}

/** The paths a shell replacement writes (guided-origin shade). */
export function shellPaths(channelId: string): string[] {
  return [
    `${channelId}.note`,
    `${channelId}.tags`,
    `${channelId}.example`,
    `${channelId}.party_example`,
    `${channelId}.instructions`,
    `${channelId}.post_instructions`,
    `${channelId}.scenarios`,
  ];
}

/** The scenarios array path shared by scenario and greeting inserts. */
export function scenariosPath(channelId: string): string {
  return `${channelId}.scenarios`;
}

/**
 * The host context the guided inputs pane narrows: the live card under
 * `universe` and, for a greeting launch, the scenario it targeted under
 * `scenario`. The pane builds the scenario/greeting source from `universe`, so
 * a flat summary leaves those steps with nothing to base a draft on.
 */
export function universeGuidedContext(
  card: UniverseCard,
  targeted?: UniverseScenario,
): GuidedContext {
  return {
    universe: card,
    ...(targeted === undefined ? {} : { scenario: targeted }),
  };
}

/** Applies one accepted guided result to the host draft (never the server). */
export function applyUniverseGuided(
  target: UniverseGuidedTarget,
  result: GuidedResult,
): void {
  if (result.kind === "universe") {
    const generated = result.universe;
    if (!generated) throw new Error("the guided universe is empty");
    const host = target.card();
    const replace = (): void => {
      const next: UniverseCard = {
        ...host,
        name: host.name,
        note: generated.note ?? "",
        tags: [...(generated.tags ?? [])],
        example: generated.example ?? "",
        party_example: generated.party_example ?? "",
        instructions: (generated.instructions ?? []).map((item) => ({ ...item })),
        post_instructions: (generated.post_instructions ?? []).map((item) => ({ ...item })),
        scenarios: (generated.scenarios ?? []).map(cloneScenario),
      };
      target.draft.setValue(target.channelId, "", next);
      markGuided(target.surfaceId, shellPaths(target.channelId));
    };
    const accepted = host.scenarios?.length ?? 0;
    if (accepted > 0) {
      confirm({
        title: "Replace the shell",
        body: `Replacing the shell clears ${accepted} accepted scenario${
          accepted === 1 ? "" : "s"
        }.`,
        confirmLabel: "Replace",
        destructive: true,
        onConfirm: replace,
      });
      return;
    }
    replace();
    return;
  }

  if (result.kind === "scenario") {
    const scenario = result.scenario;
    if (!scenario) throw new Error("the guided scenario is empty");
    const host = target.card();
    const error = scenarioNameError(host, scenario.name ?? "");
    if (error) throw new Error(error);
    const clone = cloneScenario(scenario);
    if (!clone.scope?.length) clone.scope = allScopes();
    const next: UniverseCard = {
      ...host,
      scenarios: [...(host.scenarios ?? []), clone],
    };
    target.draft.setValue(target.channelId, "", next);
    markGuided(target.surfaceId, [scenariosPath(target.channelId)]);
    return;
  }

  if (result.kind === "greeting") {
    const host = target.card();
    const index = target.selectedScenario();
    const scenarios = [...(host.scenarios ?? [])];
    if (index < 0 || index >= scenarios.length) {
      throw new Error("select a scenario before inserting greetings");
    }
    const greetings = (result.greetings ?? []).map((text) => text.trim()).filter(Boolean);
    scenarios[index] = { ...scenarios[index], first_messages: greetings };
    target.draft.setValue(target.channelId, "", { ...host, scenarios });
    markGuided(target.surfaceId, [scenariosPath(target.channelId)]);
    return;
  }

  if (result.kind === "character") {
    throw new Error("character results do not apply to a universe draft");
  }
}

/** What the surface hands the guided binding hook. */
export interface UniverseGuidedBindingArgs {
  surfaceId: string;
  /** The card name or `new`; the binding key's second segment. */
  entityKey: string;
  kind: GuidedKind;
  context: GuidedContext;
  enabled: boolean;
  apply(result: GuidedResult): void;
}

/**
 * Binds the open universe draft while it is selected. A missing binding is the
 * window's disabled Finish, never a throw; the latest closure is always used.
 */
export function useUniverseGuidedBinding(args: UniverseGuidedBindingArgs): void {
  const latest = useRef(args);
  latest.current = args;
  const { surfaceId, entityKey, kind, enabled } = args;
  const contextKey = JSON.stringify(args.context);

  useEffect(() => {
    if (!enabled) return;
    const current = latest.current;
    return registerGuidedHost({
      key: `${current.surfaceId}#${current.entityKey}`,
      kind: current.kind,
      context: current.context,
      apply: (result) => latest.current.apply(result),
    });
  }, [surfaceId, entityKey, kind, enabled, contextKey]);
}
