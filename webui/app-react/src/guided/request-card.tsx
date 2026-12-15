// Guided request card (ui-collections-guided.md 9.2). One card per request in
// creation order: kind label, status badge, `attempt N`, the frozen brief
// excerpt, the result preview, and the card actions. Scenario and greeting
// previews are editable before Accept; the edit lives in the edit buffer below,
// keyed by session+request, so a later Finish applies exactly what the card
// shows and the store keeps owning the request itself.
//
// The buffer is module-level and session-only like `guided/store.ts`: a window
// close or reload of the component does not drop an edit, and a dismissed or
// reset request prunes its entry.

import { useSyncExternalStore } from "react";
import type { ReactElement } from "react";
import { Badge, Button, Group, Paper, Stack, Text, Textarea, TextInput } from "@mantine/core";
import { createStore } from "zustand/vanilla";
import { guidedStore } from "./store";
import type { GuidedKind, GuidedRequest, GuidedResult } from "./types";

const KIND_LABEL: Record<GuidedKind, string> = {
  universe: "Universe",
  character: "Character",
  scenario: "Scenario",
  greeting: "Greeting",
};

/** Edits keyed by `sessionKey#requestId`; the store above stays request-only. */
interface EditsState {
  byKey: Record<string, GuidedResult>;
  version: number;
}

const edits = createStore<EditsState>()(() => ({ byKey: {}, version: 0 }));

function editKey(sessionKey: string, id: string): string {
  return `${sessionKey}#${id}`;
}

function subscribeEdits(listener: () => void): () => void {
  return edits.subscribe(() => listener());
}

/** Non-reactive edited preview read for Finish and the accepted list. */
export function guidedResultEdit(sessionKey: string, id: string): GuidedResult | undefined {
  return edits.getState().byKey[editKey(sessionKey, id)];
}

/** Reactive edited preview for one card; the value reference is stable. */
export function useGuidedResultEdit(sessionKey: string, id: string): GuidedResult | undefined {
  return useSyncExternalStore(subscribeEdits, () => edits.getState().byKey[editKey(sessionKey, id)]);
}

/** Bumps on every edit so a list derived from card edits re-renders. */
export function useGuidedEditsVersion(): number {
  return useSyncExternalStore(subscribeEdits, () => edits.getState().version);
}

/** Stores (`result`) or clears (`undefined`) one card's edited preview. */
export function setGuidedResultEdit(
  sessionKey: string,
  id: string,
  result: GuidedResult | undefined,
): void {
  const key = editKey(sessionKey, id);
  edits.setState((state) => {
    if (result === undefined) {
      if (!(key in state.byKey)) return state;
      const byKey = { ...state.byKey };
      delete byKey[key];
      return { byKey, version: state.version + 1 };
    }
    if (state.byKey[key] === result) return state;
    return { byKey: { ...state.byKey, [key]: result }, version: state.version + 1 };
  });
}

/** Drops edits whose request left the log (dismiss, reset, or host save). */
export function pruneGuidedResultEdits(sessionKey: string, ids: readonly string[]): void {
  const prefix = `${sessionKey}#`;
  const live = new Set(ids);
  edits.setState((state) => {
    let next: Record<string, GuidedResult> | null = null;
    for (const key of Object.keys(state.byKey)) {
      if (!key.startsWith(prefix)) continue;
      if (live.has(key.slice(prefix.length))) continue;
      next ??= { ...state.byKey };
      delete next[key];
    }
    if (!next) return state;
    return { byKey: next, version: state.version + 1 };
  });
}

function statusLabel(request: GuidedRequest): string {
  return request.status === "pending" ? "queued" : request.status;
}

function statusColor(request: GuidedRequest): string {
  if (request.status === "done") return "teal";
  if (request.status === "error") return "red";
  return "blue";
}

function briefExcerpt(request: GuidedRequest): string {
  const text = request.body.input.trim();
  if (text === "") return "(empty brief)";
  return text.length > 160 ? `${text.slice(0, 157)}...` : text;
}

export interface GuidedRequestCardProps {
  sessionKey: string;
  request: GuidedRequest;
}

/**
 * One request card; a done scenario/greeting preview is edited in place and the
 * edit is what Accept and Finish carry.
 */
export function GuidedRequestCard({ sessionKey, request }: GuidedRequestCardProps): ReactElement {
  const edit = useGuidedResultEdit(sessionKey, request.id);
  const shown = edit ?? request.result;
  const editable = request.status === "done" && !request.accepted;

  const setScenario = (patch: Partial<NonNullable<GuidedResult["scenario"]>>): void => {
    if (!editable || !shown?.scenario) return;
    setGuidedResultEdit(sessionKey, request.id, {
      ...shown,
      scenario: { ...shown.scenario, ...patch },
    });
  };

  const setGreeting = (index: number, value: string): void => {
    if (!editable || !shown?.greetings) return;
    const greetings = [...shown.greetings];
    greetings[index] = value;
    setGuidedResultEdit(sessionKey, request.id, { ...shown, greetings });
  };

  const addGreeting = (): void => {
    if (!editable || !shown) return;
    setGuidedResultEdit(sessionKey, request.id, {
      ...shown,
      greetings: [...(shown.greetings ?? []), ""],
    });
  };

  const removeGreeting = (index: number): void => {
    if (!editable || !shown?.greetings) return;
    const greetings = shown.greetings.filter((_text, at) => at !== index);
    setGuidedResultEdit(sessionKey, request.id, { ...shown, greetings });
  };

  const accept = (): void => {
    const current = shown;
    if (current?.kind === "greeting" && current.greetings) {
      // Greeting insertion replaces the set with trimmed non-empty strings, so
      // the accepted result is normalised once here and never at Finish.
      const greetings = current.greetings.map((text) => text.trim()).filter(Boolean);
      if (greetings.length > 0) {
        setGuidedResultEdit(sessionKey, request.id, { ...current, greetings });
      }
    }
    guidedStore.accept(sessionKey, request.id);
  };

  const dismiss = (): void => {
    guidedStore.dismiss(sessionKey, request.id);
    setGuidedResultEdit(sessionKey, request.id, undefined);
  };

  return (
    <Paper withBorder p="sm" radius="md" style={{ minWidth: 0 }} data-guided-card={request.id}>
      <Stack gap={6} style={{ minWidth: 0 }}>
        <Group gap={6} wrap="wrap" style={{ minWidth: 0 }}>
          <Text size="xs" c="dimmed" data-guided-kind={request.kind}>
            {KIND_LABEL[request.kind]}
          </Text>
          <Text size="sm" fw={600} style={{ minWidth: 0, flex: "1 1 auto", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {request.label}
          </Text>
          <Badge size="sm" variant="light" color={statusColor(request)} data-guided-status={request.status}>
            {statusLabel(request)}
          </Badge>
          {request.accepted ? (
            <Badge size="sm" variant="light" data-guided-accepted>
              accepted
            </Badge>
          ) : null}
          <Text size="xs" c="dimmed" style={{ whiteSpace: "nowrap" }}>
            {`attempt ${request.attempts}`}
          </Text>
        </Group>

        <Text size="xs" c="dimmed" style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
          {briefExcerpt(request)}
        </Text>

        {request.status === "error" ? (
          <Stack gap={4} style={{ minWidth: 0 }}>
            <Text size="xs" c="red" style={{ whiteSpace: "pre-wrap" }} data-guided-error>
              {request.error ?? "The request failed."}
            </Text>
            <Group gap={4} justify="flex-end">
              <Button size="compact-sm" variant="default" data-guided-retry onClick={() => guidedStore.retry(sessionKey, request.id)}>
                Retry
              </Button>
              <Button size="compact-sm" variant="default" data-guided-dismiss onClick={dismiss}>
                Dismiss
              </Button>
            </Group>
          </Stack>
        ) : request.status !== "done" || shown === undefined ? (
          <Text size="xs" c="dimmed">
            {request.status === "pending" ? "Queued." : "Generating..."}
          </Text>
        ) : (
          <Stack gap={6} style={{ minWidth: 0 }} data-guided-preview>
            {shown.universe ? (
              <Stack gap={2} style={{ minWidth: 0 }}>
                <Text size="sm" fw={600}>
                  {shown.universe.name || "(unnamed universe)"}
                </Text>
                {shown.universe.note ? (
                  <Text size="xs" c="dimmed" style={{ whiteSpace: "pre-wrap" }}>
                    {shown.universe.note}
                  </Text>
                ) : null}
                <Text size="xs" c="dimmed">
                  {`${shown.universe.instructions?.length ?? 0} instruction sets / ${shown.universe.post_instructions?.length ?? 0} post instructions`}
                </Text>
              </Stack>
            ) : null}

            {shown.character ? (
              <Stack gap={2} style={{ minWidth: 0 }}>
                <Text size="sm" fw={600}>
                  {shown.character.name || "(unnamed character)"}
                </Text>
                {shown.character.note ? (
                  <Text size="xs" c="dimmed" style={{ whiteSpace: "pre-wrap" }}>
                    {shown.character.note}
                  </Text>
                ) : null}
              </Stack>
            ) : null}

            {shown.scenario ? (
              <Stack gap={4} style={{ minWidth: 0 }} data-guided-scenario-preview>
                <TextInput
                  label="Name"
                  size="xs"
                  value={shown.scenario.name}
                  disabled={!editable}
                  onChange={(event) => setScenario({ name: event.currentTarget.value })}
                />
                <Textarea
                  label="Note"
                  size="xs"
                  autosize
                  minRows={2}
                  maxRows={6}
                  value={shown.scenario.note ?? ""}
                  disabled={!editable}
                  onChange={(event) => setScenario({ note: event.currentTarget.value })}
                />
                <Textarea
                  label="Instruction"
                  size="xs"
                  autosize
                  minRows={2}
                  maxRows={8}
                  value={shown.scenario.instruction ?? ""}
                  disabled={!editable}
                  onChange={(event) => setScenario({ instruction: event.currentTarget.value })}
                />
                <Textarea
                  label="Post instruction"
                  size="xs"
                  autosize
                  minRows={2}
                  maxRows={8}
                  value={shown.scenario.post_instruction ?? ""}
                  disabled={!editable}
                  onChange={(event) => setScenario({ post_instruction: event.currentTarget.value })}
                />
              </Stack>
            ) : null}

            {shown.greetings ? (
              <Stack gap={4} style={{ minWidth: 0 }} data-guided-greeting-preview>
                {shown.greetings.map((greeting, index) => (
                  <Group key={index} gap={4} wrap="nowrap" align="flex-start" style={{ minWidth: 0 }}>
                    <Textarea
                      size="xs"
                      autosize
                      minRows={2}
                      maxRows={8}
                      style={{ flex: "1 1 auto", minWidth: 0 }}
                      value={greeting}
                      disabled={!editable}
                      placeholder={`greeting ${index + 1}`}
                      onChange={(event) => setGreeting(index, event.currentTarget.value)}
                    />
                    {editable ? (
                      <Button size="compact-xs" variant="default" onClick={() => removeGreeting(index)}>
                        Remove
                      </Button>
                    ) : null}
                  </Group>
                ))}
                {editable ? (
                  <Group justify="flex-end">
                    <Button size="compact-xs" variant="default" data-guided-add-greeting onClick={addGreeting}>
                      Add greeting
                    </Button>
                  </Group>
                ) : null}
              </Stack>
            ) : null}

            <Group gap={4} justify="flex-end">
              <Button
                size="compact-sm"
                variant="default"
                data-guided-accept
                disabled={request.accepted}
                onClick={accept}
              >
                Accept
              </Button>
              <Button size="compact-sm" variant="default" data-guided-dismiss onClick={dismiss}>
                Dismiss
              </Button>
            </Group>
          </Stack>
        )}
      </Stack>
    </Paper>
  );
}
