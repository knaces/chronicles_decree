// Image inspector (ui-remaining-surfaces.md 9.5, Phase 3 P5.3a). Read-only
// metadata plus the regenerate overrides. Nothing here persists a patch: a
// regenerate queues a variant row (`POST .../regenerate`, 202) and leaves the
// source row untouched, a delete removes one row (`DELETE`, 204), and both
// invalidate the gallery instead of editing a cache entry.
//
// The body runs outside the chat Query provider (the ModalsProvider is its
// sibling), so reads and invalidations go through the document Query singleton
// (`getChatQueryClient`), the same client the stream pages use.
//
// Transient state lives in a session object created by the opener, read through
// `useSyncExternalStore`. That is not decoration: `ModalsProvider` renders one
// `Modal` and swaps its content for the newest sheet, so the `confirm` that
// guards a delete unmounts this body and a fresh mount would lose both the
// typed overrides and the delete outcome. The session outlives that remount.
//
// An empty override field is omitted from the body: the server's `omitempty`
// path inherits the source value (chat/image.go `RegenerateImage`), so the form
// only sends what the operator actually changed.

import { useSyncExternalStore } from "react";
import type { ReactElement } from "react";
import {
  Alert,
  Button,
  Divider,
  Group,
  NumberInput,
  Stack,
  Text,
  Textarea,
  TextInput,
} from "@mantine/core";
import type { ChatImage } from "../chat/data/wire";
import { apiJSON } from "../api/http";
import { chatKeys } from "../chat/data/keys";
import { getChatQueryClient } from "../chat/data/query-client";
import { confirm, dialog } from "../shell/dialogs";

/** The panel's form width, not a surface size. */
const DIALOG_WIDTH = 640;

/** `POST .../regenerate` answer; only the new row is interesting and unused. */
interface RegenerateReply {
  image: ChatImage;
  job: unknown;
}

interface Overrides {
  prompt: string;
  negative: string;
  focus: string;
  width: string;
  height: string;
  seed: string;
  steps: string;
  cfg: string;
}

interface RegenerateBody {
  prompt?: string;
  negative?: string;
  focus?: string;
  width?: number;
  height?: number;
  seed?: number;
  steps?: number;
  cfg?: number;
}

const EMPTY_OVERRIDES: Overrides = {
  prompt: "",
  negative: "",
  focus: "",
  width: "",
  height: "",
  seed: "",
  steps: "",
  cfg: "",
};

interface InspectorState {
  overrides: Overrides;
  busy: "regenerate" | "delete" | null;
  error: string | null;
  result: string | null;
  /** Bumped by every patch, so a store read is comparable by identity. */
  version: number;
}

/** One open inspector's transient state; owned by the opener, never a row. */
export interface InspectorSession {
  getState(): InspectorState;
  subscribe(listener: () => void): () => void;
  patch(patch: Partial<Omit<InspectorState, "version">>): void;
}

function createInspectorSession(): InspectorSession {
  let state: InspectorState = {
    overrides: { ...EMPTY_OVERRIDES },
    busy: null,
    error: null,
    result: null,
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

/** Unix seconds -> local date-time; absent or zero reads as unknown. */
function formatWhen(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "unknown";
  return new Date(seconds * 1000).toLocaleString();
}

function failureMessage(failure: unknown): string {
  return failure instanceof Error && failure.message !== "" ? failure.message : "The request failed.";
}

function textField(value: string): string | undefined {
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

/** Numeric override; zero and non-finite are "not set" (the server trims too). */
function numberField(value: string): number | undefined {
  if (value.trim() === "") return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

/** Only edited, non-empty fields: never `status`, `model`, or `provider`. */
function bodyOf(overrides: Overrides): RegenerateBody {
  const body: RegenerateBody = {};
  const prompt = textField(overrides.prompt);
  if (prompt !== undefined) body.prompt = prompt;
  const negative = textField(overrides.negative);
  if (negative !== undefined) body.negative = negative;
  const focus = textField(overrides.focus);
  if (focus !== undefined) body.focus = focus;
  const width = numberField(overrides.width);
  if (width !== undefined) body.width = width;
  const height = numberField(overrides.height);
  if (height !== undefined) body.height = height;
  const seed = numberField(overrides.seed);
  if (seed !== undefined) body.seed = seed;
  const steps = numberField(overrides.steps);
  if (steps !== undefined) body.steps = steps;
  const cfg = numberField(overrides.cfg);
  if (cfg !== undefined) body.cfg = cfg;
  return body;
}

const LABEL_STYLE = { flex: "0 0 110px" } as const;
const VALUE_STYLE = { minWidth: 0, wordBreak: "break-word" } as const;

function MetaRow({
  name,
  label,
  value,
}: {
  name: string;
  label: string;
  value: string | number | undefined;
}): ReactElement {
  const empty = value === undefined || value === "";
  return (
    <Group gap={8} wrap="nowrap" align="flex-start" data-media-field={name}>
      <Text size="xs" c="dimmed" style={LABEL_STYLE}>
        {label}
      </Text>
      <Text size="xs" style={VALUE_STYLE}>
        {empty ? "-" : String(value)}
      </Text>
    </Group>
  );
}

export interface MediaInspectorProps {
  image: ChatImage;
  chatId: number;
  session: InspectorSession;
  onClose(): void;
}

export function MediaInspectorDialog({
  image,
  chatId,
  session,
  onClose,
}: MediaInspectorProps): ReactElement {
  const state = useSyncExternalStore(session.subscribe, session.getState);
  const { overrides, busy, error, result } = state;

  const update = (key: keyof Overrides, value: string): void => {
    session.patch({ overrides: { ...session.getState().overrides, [key]: value } });
  };

  const invalidate = (): Promise<void> =>
    getChatQueryClient().invalidateQueries({ queryKey: chatKeys.images(chatId) });

  const regenerate = async (): Promise<void> => {
    if (session.getState().busy !== null) return;
    session.patch({ busy: "regenerate", error: null, result: null });
    try {
      await apiJSON<RegenerateReply>(`/chats/${chatId}/images/${image.id}/regenerate`, {
        method: "POST",
        body: bodyOf(session.getState().overrides),
      });
      await invalidate();
      session.patch({ busy: null, result: "A variant was queued." });
    } catch (failure) {
      session.patch({ busy: null, error: failureMessage(failure) });
    }
  };

  const remove = async (): Promise<void> => {
    if (session.getState().busy !== null) return;
    session.patch({ busy: "delete", error: null, result: null });
    try {
      await apiJSON<void>(`/chats/${chatId}/images/${image.id}`, { method: "DELETE" });
      await invalidate();
      onClose();
    } catch (failure) {
      // The row is still there, so the inspector comes back with the failure.
      session.patch({ busy: null, error: failureMessage(failure) });
    }
  };

  const requestDelete = (): void => {
    confirm({
      title: "Delete image",
      body: `Delete image #${image.id}? The generated asset is removed and cannot be restored.`,
      confirmLabel: "Delete",
      destructive: true,
      onConfirm: () => {
        void remove();
      },
    });
  };

  const reset = (): void => {
    session.patch({ overrides: { ...EMPTY_OVERRIDES }, error: null, result: null });
  };

  const size =
    image.width !== undefined && image.height !== undefined
      ? `${image.width}x${image.height}`
      : undefined;

  return (
    <Stack gap="sm" data-media-inspector="true" data-media-image={String(image.id)}>
      <Stack gap={2}>
        <MetaRow name="status" label="Status" value={image.status} />
        <MetaRow name="prompt" label="Prompt" value={image.prompt} />
        <MetaRow name="negative" label="Negative" value={image.negative} />
        <MetaRow name="focus" label="Focus" value={image.focus} />
        <MetaRow name="size" label="Size" value={size} />
        <MetaRow name="seed" label="Seed" value={image.seed} />
        <MetaRow name="steps" label="Steps" value={image.steps} />
        <MetaRow name="cfg" label="CFG" value={image.cfg} />
        <MetaRow name="model" label="Model" value={image.model} />
        <MetaRow name="provider" label="Provider" value={image.provider} />
        <MetaRow name="anchor-turn" label="Anchor turn" value={image.anchor_turn_id} />
        <MetaRow name="created" label="Created" value={formatWhen(image.created_at)} />
        <MetaRow name="updated" label="Updated" value={formatWhen(image.updated_at)} />
        <MetaRow name="id" label="Id" value={image.id} />
        {image.error !== undefined && image.error !== "" ? (
          <MetaRow name="error" label="Error" value={image.error} />
        ) : null}
      </Stack>

      <Divider />

      <Text size="sm" fw={500}>
        Regenerate overrides
      </Text>
      <Text size="xs" c="dimmed">
        Empty fields inherit the source image. A regenerate queues a variant; this image is not
        changed.
      </Text>

      <Textarea
        label="Prompt"
        autosize
        minRows={2}
        maxRows={6}
        value={overrides.prompt}
        disabled={busy !== null}
        data-media-override="prompt"
        onChange={(event) => update("prompt", event.currentTarget.value)}
      />
      <Textarea
        label="Negative"
        autosize
        minRows={2}
        maxRows={4}
        value={overrides.negative}
        disabled={busy !== null}
        data-media-override="negative"
        onChange={(event) => update("negative", event.currentTarget.value)}
      />
      <TextInput
        label="Focus"
        value={overrides.focus}
        disabled={busy !== null}
        data-media-override="focus"
        onChange={(event) => update("focus", event.currentTarget.value)}
      />
      <Group gap="sm" grow>
        <NumberInput
          label="Width"
          min={0}
          step={64}
          value={overrides.width}
          disabled={busy !== null}
          data-media-override="width"
          onChange={(value) => update("width", typeof value === "number" ? String(value) : value)}
        />
        <NumberInput
          label="Height"
          min={0}
          step={64}
          value={overrides.height}
          disabled={busy !== null}
          data-media-override="height"
          onChange={(value) => update("height", typeof value === "number" ? String(value) : value)}
        />
      </Group>
      <Group gap="sm" grow>
        <NumberInput
          label="Seed"
          min={0}
          step={1}
          value={overrides.seed}
          disabled={busy !== null}
          data-media-override="seed"
          onChange={(value) => update("seed", typeof value === "number" ? String(value) : value)}
        />
        <NumberInput
          label="Steps"
          min={0}
          step={1}
          value={overrides.steps}
          disabled={busy !== null}
          data-media-override="steps"
          onChange={(value) => update("steps", typeof value === "number" ? String(value) : value)}
        />
        <NumberInput
          label="CFG"
          min={0}
          step={0.5}
          value={overrides.cfg}
          disabled={busy !== null}
          data-media-override="cfg"
          onChange={(value) => update("cfg", typeof value === "number" ? String(value) : value)}
        />
      </Group>

      {error !== null ? (
        <Alert color="red" p="xs" data-media-error="true">
          {error}
        </Alert>
      ) : null}
      {result !== null ? (
        <Text size="xs" c="teal" data-media-success="true">
          {result}
        </Text>
      ) : null}

      <Group justify="flex-end" gap="sm">
        <Button
          variant="subtle"
          size="sm"
          data-media-action="reset"
          disabled={busy !== null}
          onClick={reset}
        >
          Reset fields
        </Button>
        <Button
          color="red"
          variant="light"
          size="sm"
          data-media-action="delete"
          disabled={busy !== null}
          onClick={requestDelete}
        >
          Delete
        </Button>
        <Button
          size="sm"
          data-media-action="regenerate"
          data-ui-state={busy === "regenerate" ? "loading" : undefined}
          loading={busy === "regenerate"}
          disabled={busy !== null}
          onClick={() => void regenerate()}
        >
          Regenerate
        </Button>
        <Button
          variant="default"
          size="sm"
          data-media-action="close"
          disabled={busy === "delete"}
          onClick={onClose}
        >
          Close
        </Button>
      </Group>
    </Stack>
  );
}

/** Opens the inspector through the one dialog family; returns its modal id. */
export function openInspectorDialog(image: ChatImage, chatId: number): string {
  const session = createInspectorSession();
  return dialog({
    title: `Image ${image.id}`,
    width: DIALOG_WIDTH,
    body: (close) => (
      <MediaInspectorDialog image={image} chatId={chatId} session={session} onClose={close} />
    ),
  });
}
