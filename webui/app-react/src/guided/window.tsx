// Guided window body (ui-collections-guided.md 5.5, 9.1-9.6; ui-integration-remediation
// R3.1). One P2 floating window per host+kind: a stepper over that window's
// kinds, the inputs/request split body, and the `Back`/`Next`/`Finish`/`Cancel`
// footer. Generation lives in `guidedStore`; `Finish` only calls the host
// binding's `apply`, so the window never writes the server and the host footer
// stays the only Save.
//
// The layer is the document's (RM-1); this module owns no mount, no manager, and
// no tab registration. `guided/open.ts` registers the transient
// `guided:<kind>:<hostEntityKey>` tab through the bound app-level host, and the
// surface body adapter (`surfaces/bodies/guided.tsx`) resolves the request and
// supplies `onClose`. Closing only asks that seam: the manager owns the open
// set, `transfers: []` on the surface def leaves Close as the only menu entry,
// and a transient key is never persisted or restored.

import { useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { CSSProperties, ReactElement } from "react";
import { Button, Group, Stepper, Text } from "@mantine/core";
import { confirm } from "../shell/dialogs";
import { guidedHostFor } from "./hosts";
import { GuidedInputsPane } from "./inputs-pane";
import type { GuidedOpenRequest } from "./open";
import { GuidedRequestLog } from "./request-log";
import { guidedResultEdit, useGuidedEditsVersion } from "./request-card";
import { GuidedSplit, guidedLayoutFor, useContainerWidth } from "./split-layout";
import { guidedStore } from "./store";
import { emptyGuidedState, guidedSessionKey } from "./types";
import type { GuidedKind, GuidedState, GuidedStoreState } from "./types";
import type { UniverseScenario } from "../api/entities";

const STEP_KINDS: Record<GuidedKind, readonly GuidedKind[]> = {
  universe: ["universe", "scenario", "greeting"],
  scenario: ["scenario", "greeting"],
  greeting: ["greeting"],
  character: ["character"],
};

function stepLabel(windowKind: GuidedKind, step: GuidedKind): string {
  if (step === "universe") return "Shell";
  if (step === "character") return "Character";
  if (step === "scenario") return windowKind === "universe" ? "Scenario(s)" : "Scenario";
  return windowKind === "greeting" ? "Greeting" : "Greeting(s)";
}

/** A pristine session for a step kind that has never been used. */
const EMPTY_SESSION = emptyGuidedState();

const ROOT_STYLE: CSSProperties = {
  // The measured body width drives the layout, never the viewport.
  containerType: "inline-size",
  display: "flex",
  flexDirection: "column",
  gap: "var(--ui-space-2)",
  minWidth: 0,
  minHeight: 0,
  height: "100%",
  padding: "var(--ui-space-3)",
  overflow: "hidden",
};

export interface GuidedWindowProps {
  /** The host draft this window targets and the kind it runs. */
  request: GuidedOpenRequest;
  /** Closes this window through the owning manager; the session is untouched. */
  onClose(): void;
  /** Test seam: the body width before the first observer measurement. */
  initialWidth?: number;
}

function useGuidedStore(): GuidedStoreState {
  return useSyncExternalStore(guidedStore.subscribe, guidedStore.getState);
}

/**
 * The window body: stepper, split panes, and the one footer that inserts on
 * Finish and never writes the server.
 */
export function GuidedWindow({ request, onClose, initialWidth = 0 }: GuidedWindowProps): ReactElement {
  const state = useGuidedStore();
  // Edits live beside the store, so an edited preview must re-render the list.
  const editVersion = useGuidedEditsVersion();
  const [step, setStep] = useState(0);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const width = useContainerWidth(rootRef, initialWidth);
  const layout = guidedLayoutFor(width);

  const hostKey = `${request.hostSurfaceId}#${request.hostEntityKey}`;
  const stepKinds = STEP_KINDS[request.kind];
  const sessionKeys = stepKinds.map((kind) =>
    guidedSessionKey(request.hostSurfaceId, request.hostEntityKey, kind),
  );
  const scenarioSessionKey = guidedSessionKey(
    request.hostSurfaceId,
    request.hostEntityKey,
    "scenario",
  );

  const sessionOf = (index: number): GuidedState =>
    state[sessionKeys[index]!] ?? EMPTY_SESSION;

  const scenarioIndex = stepKinds.indexOf("scenario");
  const scenarioRequests =
    scenarioIndex >= 0
      ? sessionOf(scenarioIndex).byKind.scenario.requests
      : (state[scenarioSessionKey] ?? EMPTY_SESSION).byKind.scenario.requests;

  // Accepted scenario results (edited previews included) the greeting step may
  // target; the scenario session survives a window close, so this also works
  // when the greeting window opened on its own.
  const scenarios = useMemo(() => {
    const list: UniverseScenario[] = [];
    for (const item of scenarioRequests) {
      if (!item.accepted) continue;
      const scenario =
        guidedResultEdit(scenarioSessionKey, item.id)?.scenario ?? item.result?.scenario;
      if (scenario !== undefined) list.push(scenario);
    }
    return list;
  }, [scenarioRequests, scenarioSessionKey, editVersion]);

  const acceptedByStep = stepKinds.map((kind, index) => {
    const sessionKey = sessionKeys[index]!;
    return sessionOf(index).byKind[kind].requests.filter(
      (item) => item.accepted && (guidedResultEdit(sessionKey, item.id) ?? item.result) !== undefined,
    );
  });
  const totalAccepted = acceptedByStep.reduce((sum, list) => sum + list.length, 0);

  const active = Math.min(step, stepKinds.length - 1);
  const currentKind = stepKinds[active]!;
  const currentSessionKey = sessionKeys[active]!;
  const currentInputs = sessionOf(active).byKind[currentKind].inputs;
  const currentRequests = sessionOf(active).byKind[currentKind].requests;

  let running = 0;
  let done = 0;
  let totalRequests = 0;
  stepKinds.forEach((kind, index) => {
    for (const item of sessionOf(index).byKind[kind].requests) {
      totalRequests += 1;
      if (item.status === "pending" || item.status === "running") running += 1;
      if (item.status === "done") done += 1;
    }
  });

  const binding = guidedHostFor(hostKey);
  const canBack = active > 0;
  const canNext = active < stepKinds.length - 1 && acceptedByStep[active]!.length > 0;
  const canFinish = totalAccepted > 0 && binding !== undefined;

  const goToStep = (next: number): void => {
    if (next === active || next < 0 || next >= stepKinds.length) return;
    if (next > active) {
      const forward = acceptedByStep.slice(0, next).every((list) => list.length > 0);
      if (!forward) return;
    }
    setStep(next);
  };

  const finish = (): void => {
    // The binding marks its own guided origin; this only inserts.
    const target = guidedHostFor(hostKey);
    if (target === undefined) return;
    stepKinds.forEach((kind, index) => {
      const sessionKey = sessionKeys[index]!;
      for (const item of sessionOf(index).byKind[kind].requests) {
        if (!item.accepted) continue;
        const result = guidedResultEdit(sessionKey, item.id) ?? item.result;
        if (result !== undefined) target.apply(result);
      }
    });
    onClose();
  };

  const cancel = (): void => {
    if (totalRequests === 0) {
      onClose();
      return;
    }
    const reset = (): void => {
      for (const sessionKey of sessionKeys) guidedStore.reset(sessionKey);
      onClose();
    };
    confirm({
      title: "Discard guided requests",
      body: "Close guided and clear its requests? Nothing has been inserted into the draft.",
      confirmLabel: "Discard requests",
      destructive: true,
      onConfirm: reset,
    });
  };

  return (
    <div
      ref={rootRef}
      data-ui-surface="guided-window"
      data-guided-width={width}
      style={ROOT_STYLE}
    >
      <Stepper
        active={active}
        size="sm"
        allowNextStepsSelect={false}
        onStepClick={goToStep}
        data-guided-stepper
      >
        {stepKinds.map((kind) => (
          <Stepper.Step key={kind} label={stepLabel(request.kind, kind)} data-guided-step={kind} />
        ))}
      </Stepper>
      <Text size="xs" c="dimmed" data-guided-status>
        {`${running} running / ${done} done`}
      </Text>

      <GuidedSplit
        layout={layout}
        requestCount={currentRequests.length}
        inputs={
          <GuidedInputsPane
            kind={currentKind}
            sessionKey={currentSessionKey}
            hostKey={hostKey}
            inputs={currentInputs}
            requests={currentRequests}
            scenarios={scenarios}
          />
        }
        requests={
          <GuidedRequestLog
            sessionKey={currentSessionKey}
            requests={currentRequests}
            hasRequests={totalRequests > 0}
          />
        }
      />

      <Group gap="xs" wrap="wrap" justify="flex-end" style={{ minWidth: 0 }} data-guided-footer>
        {binding === undefined ? (
          <Text size="xs" c="red" mr="auto" data-guided-host-changed>
            Host changed; reopen from the editor
          </Text>
        ) : null}
        <Button
          variant="default"
          data-guided-action="back"
          disabled={!canBack}
          onClick={() => setStep(active - 1)}
        >
          Back
        </Button>
        <Button
          variant="default"
          data-guided-action="next"
          disabled={!canNext}
          onClick={() => setStep(active + 1)}
        >
          Next
        </Button>
        <Button variant="filled" data-guided-action="finish" disabled={!canFinish} onClick={finish}>
          Finish
        </Button>
        <Button variant="default" data-guided-action="cancel" onClick={cancel}>
          Cancel
        </Button>
      </Group>
    </div>
  );
}
