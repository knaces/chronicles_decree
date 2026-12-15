// New starred entry dialog (ui-remaining-surfaces.md 13 P5.4b row 13, D-4b-6).
// Two writes, one dialog: step 1 creates the chat-scope entry over the legacy
// note defaults, step 2 stars it. A 409 from step 1 stays inline (the name is
// the operator's choice, so there is no auto-rename loop); a step-2 failure
// keeps the dialog open and names the created entry, with a Retry that repeats
// only the starring write.
//
// The body runs outside the chat Query provider (the `ModalsProvider` is its
// sibling) and Mantine swaps the modal content for the newest sheet, so the
// opener owns the transient session and the body reads it through
// `useSyncExternalStore`, exactly like the media inspector. The panel passes
// write thunks, so the panel's query client owns every invalidation.

import { useSyncExternalStore } from "react";
import type { ReactElement } from "react";
import { Button, Group, Stack, Text, Textarea, TextInput } from "@mantine/core";
import { dialog } from "../../shell/dialogs";
import { starredErrorMessage } from "./starred-queries";

/** A panel form width, not a surface size. */
const DIALOG_WIDTH = 560;

export interface NewEntryHost {
  /** First free `note <n>` at open time (`firstFreeNoteName`). */
  initialName: string;
  /** Step 1: create the chat entry; invalidates the list and the book list. */
  create(name: string, note: string): Promise<void>;
  /** Step 2: star the created entry; invalidates the list. */
  star(name: string): Promise<void>;
}

interface NewEntryState {
  name: string;
  note: string;
  busy: boolean;
  /** Set once step 1 succeeded; the step-2 retry targets this exact name. */
  createdName: string | null;
  error: string | null;
  /** Bumped by every patch, so a store read is comparable by identity. */
  version: number;
}

export interface NewEntrySession {
  getState(): NewEntryState;
  subscribe(listener: () => void): () => void;
  patch(patch: Partial<Omit<NewEntryState, "version">>): void;
}

function createSession(initialName: string): NewEntrySession {
  let state: NewEntryState = {
    name: initialName,
    note: "",
    busy: false,
    createdName: null,
    error: null,
    version: 0,
  };
  const listeners = new Set<() => void>();
  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    patch(patch) {
      state = { ...state, ...patch, version: state.version + 1 };
      for (const listener of [...listeners]) listener();
    },
  };
}

function NewEntryDialog(props: {
  host: NewEntryHost;
  session: NewEntrySession;
  onClose(): void;
}): ReactElement {
  const { host, session } = props;
  const state = useSyncExternalStore(session.subscribe, session.getState);
  const retrying = state.createdName !== null;
  const locked = state.busy || retrying;

  const submit = async (): Promise<void> => {
    if (session.getState().busy) return;
    const current = session.getState();
    let created = current.createdName;
    if (created === null) {
      const name = current.name.trim();
      if (name === "") {
        session.patch({ error: "Enter a name for the entry." });
        return;
      }
      // Step 1. A failure (409 included) stays inline: the name never changes
      // behind the operator, and no entry exists yet.
      session.patch({ busy: true, error: null });
      try {
        await host.create(name, current.note);
      } catch (failure) {
        session.patch({ busy: false, error: starredErrorMessage(failure) });
        return;
      }
      created = name;
      session.patch({ createdName: name });
    } else {
      session.patch({ busy: true, error: null });
    }
    // Step 2. A failure keeps the dialog open with the created name, so Retry
    // repeats only this write.
    try {
      await host.star(created);
    } catch (failure) {
      session.patch({
        busy: false,
        error: `Entry "${created}" was created; starring failed: ${starredErrorMessage(failure)}`,
      });
      return;
    }
    props.onClose();
  };

  return (
    <Stack gap="sm" data-ui-starred-dialog="new">
      <TextInput
        label="Name"
        description="The chat lorebook entry this star points at."
        value={state.name}
        disabled={locked}
        data-ui-starred-name="true"
        onChange={(event) => session.patch({ name: event.currentTarget.value })}
      />
      <Textarea
        label="Note"
        description="The text Insert appends to the composer."
        autosize
        minRows={3}
        maxRows={8}
        value={state.note}
        disabled={locked}
        data-ui-starred-note="true"
        onChange={(event) => session.patch({ note: event.currentTarget.value })}
      />
      {retrying ? (
        <Text size="xs" c="dimmed" data-ui-starred-created="true">
          {`Entry "${state.createdName}" was created.`}
        </Text>
      ) : null}
      {state.error !== null ? (
        <Text size="xs" c="red" data-ui-starred-dialog-error="true">
          {state.error}
        </Text>
      ) : null}
      {state.busy ? (
        <Text size="xs" c="dimmed" data-ui-starred-dialog-pending="true">
          {state.createdName === null ? "Creating entry..." : "Starring..."}
        </Text>
      ) : null}
      <Group justify="flex-end" gap="sm">
        <Button
          variant="default"
          size="sm"
          data-ui-starred-dialog-cancel="true"
          disabled={state.busy}
          onClick={props.onClose}
        >
          Cancel
        </Button>
        <Button
          size="sm"
          data-ui-starred-dialog-submit="true"
          loading={state.busy}
          disabled={state.busy}
          onClick={() => void submit()}
        >
          {retrying ? "Retry" : "Create"}
        </Button>
      </Group>
    </Stack>
  );
}

/** Opens the two-step dialog through the one dialog family; returns its modal id. */
export function openNewEntryDialog(host: NewEntryHost): string {
  const session = createSession(host.initialName);
  return dialog({
    title: "New starred entry",
    width: DIALOG_WIDTH,
    body: (close) => <NewEntryDialog host={host} session={session} onClose={close} />,
  });
}
