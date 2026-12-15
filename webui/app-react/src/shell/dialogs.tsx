// The only dialog implementation (ui-foundation.md F-14, 13.2).
//
// Every helper goes through `@mantine/modals` events; no screen mounts a local
// `<Modal>`. Transient input values live in `useState` inside the dialog body
// (never a persisted row). Copy is imperative and names the blast radius; the
// dialog states what is lost, not "Are you sure?".

import { useState } from "react";
import type { ReactElement, ReactNode } from "react";
import { Button, Group, Stack, Text, TextInput } from "@mantine/core";
import { modals } from "@mantine/modals";
import { overlayStack } from "./overlay-stack";

export interface ConfirmOptions {
  title: string;
  body: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Destructive dialogs keep the overlay click inert and color the action. */
  destructive?: boolean;
  /** When set, the confirm action stays disabled until the text matches. */
  requireText?: string;
  onConfirm?: () => void;
  onCancel?: () => void;
}

export interface PromptOptions {
  title: string;
  label: string;
  initial?: string;
  placeholder?: string;
  /** Returns the inline error message, or null when the value is valid. */
  validate?: (value: string) => string | null;
  onSubmit: (value: string) => void;
}

export interface DiscardGuardOptions {
  /** Names the surface inside the sheet, e.g. "Chat settings". */
  surfaceTitle?: string;
  body?: ReactNode;
  /** Save renders only with `onSave`; `false` disables it with `saveReason`. */
  canSave?: boolean;
  saveReason?: string;
  /** Copy shown after a failed save; `null` falls back to the default. */
  saveError?: string | null;
  /** Action labels; the multi-surface sheet says "Save all" / "Discard all". */
  saveLabel?: string;
  discardLabel?: string;
  stayLabel?: string;
  /** Resolving `false` or throwing keeps the sheet open and dirty. */
  onSave?: () => void | Promise<boolean | void>;
  onDiscard: () => void;
  onStay?: () => void;
  /** Stay + focus the first invalid field, so the sheet never traps. */
  onReview?: () => void;
}

const DISCARD_TITLE = "Unsaved changes";
const DISCARD_BODY =
  "Your edits are not saved. Save them to keep the work, discard them to lose it, or stay on this page.";
const DISCARD_SAVE_ERROR = "The work could not be saved. Stay to try again, or discard the edits.";

const DEFAULT_SAVE_LABEL = "Save";
const DEFAULT_DISCARD_LABEL = "Discard";
const DEFAULT_STAY_LABEL = "Stay";

/** Distinguishes one sheet from the next so its transient state cannot leak. */
let guardSequence = 0;

/**
 * Pushes the dialog's one Esc entry and returns the modal id. The entry is
 * removed from the `onClose` Mantine calls for confirm, cancel, the close
 * button, `modals.close(id)`, and `closeAll()`, so no dialog leaks a layer and
 * `modals` stays the only dialog implementation.
 *
 * Removal waits one microtask: Mantine's own window-capture Escape handler
 * closes the dialog before the stack's listener sees the key, and the entry has
 * to still be there so that same Escape cannot also close the layer below.
 */
function trackDialog(open: (onClose: () => void) => string): string {
  let entryId: string | null = null;
  const removeEntry = () => {
    const id = entryId;
    if (id === null) return;
    entryId = null;
    queueMicrotask(() => overlayStack.remove(id));
  };
  const modalId = open(removeEntry);
  entryId = overlayStack.push({ kind: "dialog", onEsc: () => modals.close(modalId) });
  return modalId;
}

function DialogBody({ body }: { body: ReactNode }): ReactElement {
  return typeof body === "string" ? <Text size="sm">{body}</Text> : <>{body}</>;
}

function TypedConfirmBody({
  body,
  required,
  onValidityChange,
}: {
  body: ReactNode;
  required: string;
  onValidityChange(valid: boolean): void;
}): ReactElement {
  const [value, setValue] = useState("");
  return (
    <Stack gap="sm">
      <DialogBody body={body} />
      <TextInput
        label={`Type "${required}" to confirm`}
        value={value}
        onChange={(event) => {
          const next = event.currentTarget.value;
          setValue(next);
          onValidityChange(next === required);
        }}
        data-ui-confirm-input
      />
    </Stack>
  );
}

export function confirm(options: ConfirmOptions): string {
  const {
    title,
    body,
    confirmLabel = "Confirm",
    cancelLabel = "Cancel",
    destructive = false,
    requireText,
    onConfirm,
    onCancel,
  } = options;
  const required = requireText && requireText.length > 0 ? requireText : undefined;
  const confirmProps = { color: destructive ? "red" : undefined, disabled: required !== undefined };
  let modalId = "";

  modalId = trackDialog((onClose) =>
    modals.openConfirmModal({
      title,
      centered: true,
      closeOnClickOutside: !destructive,
      labels: { confirm: confirmLabel, cancel: cancelLabel },
      confirmProps,
      onConfirm,
      onCancel,
      onClose,
      children: required ? (
        <TypedConfirmBody
          body={body}
          required={required}
          onValidityChange={(valid) =>
            modals.updateModal({
              modalId,
              confirmProps: { ...confirmProps, disabled: !valid },
            })
          }
        />
      ) : (
        <DialogBody body={body} />
      ),
    }),
  );

  return modalId;
}

function PromptBody({
  label,
  initial,
  placeholder,
  validate,
  onSubmit,
  onClose,
}: {
  label: string;
  initial: string;
  placeholder?: string;
  validate?: (value: string) => string | null;
  onSubmit: (value: string) => void;
  onClose(): void;
}): ReactElement {
  const [value, setValue] = useState(initial);
  const error = validate ? validate(value) : null;

  const submit = () => {
    if (validate && validate(value) !== null) return;
    onSubmit(value);
    onClose();
  };

  return (
    <Stack gap="sm">
      <TextInput
        label={label}
        value={value}
        placeholder={placeholder}
        data-autofocus
        data-ui-dialog-input
        onChange={(event) => setValue(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            submit();
          }
        }}
      />
      {error ? (
        <Text c="red" size="xs" data-ui-dialog-error>
          {error}
        </Text>
      ) : null}
      <Group justify="flex-end" gap="sm">
        <Button variant="default" onClick={onClose}>
          Cancel
        </Button>
        <Button onClick={submit} disabled={error !== null} data-ui-dialog-save>
          Save
        </Button>
      </Group>
    </Stack>
  );
}

export function prompt(options: PromptOptions): string {
  const { title, label, initial = "", placeholder, validate, onSubmit } = options;
  let modalId = "";

  modalId = trackDialog((onClose) =>
    modals.open({
      title,
      centered: true,
      onClose,
      children: (
        <PromptBody
          label={label}
          initial={initial}
          placeholder={placeholder}
          validate={validate}
          onSubmit={onSubmit}
          onClose={() => modals.close(modalId)}
        />
      ),
    }),
  );

  return modalId;
}

export interface DialogOptions {
  title: string;
  /**
   * The dialog body. It receives its own id-scoped close, so a form that writes
   * on submit (never on a draft) can dismiss itself when the write resolves.
   */
  body(close: () => void): ReactNode;
  /** Preferred max width in px; Mantine clamps it to the viewport. */
  width?: number;
  /** Runs on every exit path: an action, the close button, Esc, or the backdrop. */
  onClose?: () => void;
}

/**
 * A body-carrying dialog for a form whose controls commit one at a time (the
 * party member and add-member dialogs, ui-remaining-surfaces.md 9.1). It rides
 * the same `modals` entry and the same overlay-stack entry as `confirm` and
 * `prompt`: no screen mounts a second `<Modal>` or a second Esc layer.
 */
export function dialog(options: DialogOptions): string {
  const { title, body, width, onClose } = options;
  let modalId = "";

  modalId = trackDialog((close) =>
    modals.open({
      title,
      centered: true,
      size: width,
      onClose: () => {
        onClose?.();
        close();
      },
      children: body(() => modals.close(modalId)),
    }),
  );

  return modalId;
}

/** Shared between the dialog helper and its body: one flow, one close path. */
interface DiscardFlow {
  /** A save is in flight: Escape, the close button, and every action are inert. */
  saving: boolean;
  /** An action already ran, so the closing `onClose` must not report Stay. */
  settled: boolean;
}

function DiscardGuardBody({
  surfaceTitle,
  body,
  canSave,
  saveReason,
  saveError,
  saveLabel,
  discardLabel,
  stayLabel,
  onSave,
  onDiscard,
  onStay,
  onReview,
  flow,
  setPending,
  onClose,
}: {
  surfaceTitle?: string;
  body: ReactNode;
  canSave?: boolean;
  saveReason?: string;
  saveError?: string | null;
  saveLabel?: string;
  discardLabel?: string;
  stayLabel?: string;
  onSave?: () => void | Promise<boolean | void>;
  onDiscard: () => void;
  onStay?: () => void;
  onReview?: () => void;
  flow: DiscardFlow;
  setPending(pending: boolean): void;
  onClose(): void;
}): ReactElement {
  const [pending, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const saveDisabled = pending || canSave === false;

  const settle = (action: () => void) => {
    flow.settled = true;
    action();
    onClose();
  };

  const runSave = async () => {
    if (!onSave || saveDisabled) return;
    setSaving(true);
    setPending(true);
    setError(null);
    try {
      const result = await onSave();
      if (result === false) {
        setError(saveError ?? DISCARD_SAVE_ERROR);
        setSaving(false);
        setPending(false);
        return;
      }
      settle(() => {});
    } catch {
      setError(saveError ?? DISCARD_SAVE_ERROR);
      setSaving(false);
      setPending(false);
    }
  };

  return (
    <Stack gap="sm">
      {surfaceTitle ? (
        <Text size="sm" fw={500} data-ui-dialog-surface>
          {surfaceTitle}
        </Text>
      ) : null}
      <DialogBody body={body} />
      {canSave === false && saveReason ? (
        <Text size="xs" c="dimmed" data-ui-dialog-save-reason>
          {saveReason}
        </Text>
      ) : null}
      {error ? (
        <Text c="red" size="xs" data-ui-dialog-error>
          {error}
        </Text>
      ) : null}
      {pending ? (
        <Text size="sm" c="dimmed" data-ui-dialog-pending>
          Saving...
        </Text>
      ) : null}
      <Group justify="flex-end" gap="sm">
        <Button
          variant="default"
          disabled={pending}
          onClick={() => settle(() => onStay?.())}
          data-ui-dialog-stay
        >
          {stayLabel}
        </Button>
        {onReview ? (
          <Button
            variant="default"
            disabled={pending}
            onClick={() => settle(onReview)}
            data-ui-dialog-review
          >
            Review
          </Button>
        ) : null}
        {onSave ? (
          <Button
            variant="default"
            disabled={saveDisabled}
            onClick={() => void runSave()}
            data-ui-dialog-save
          >
            {saveLabel}
          </Button>
        ) : null}
        <Button
          color="red"
          disabled={pending}
          onClick={() => settle(onDiscard)}
          data-ui-dialog-discard
        >
          {discardLabel}
        </Button>
      </Group>
    </Stack>
  );
}

export function discardGuard(options: DiscardGuardOptions): string {
  const {
    surfaceTitle,
    body = DISCARD_BODY,
    canSave,
    saveReason,
    saveError,
    saveLabel = DEFAULT_SAVE_LABEL,
    discardLabel = DEFAULT_DISCARD_LABEL,
    stayLabel = DEFAULT_STAY_LABEL,
    onSave,
    onDiscard,
    onStay,
    onReview,
  } = options;
  const flow: DiscardFlow = { saving: false, settled: false };
  // Mantine can reuse the modal fiber between two sheets, so the body is keyed
  // per call: a stale "Saving..." or error from a closed sheet never leaks into
  // the next decision.
  guardSequence += 1;
  const guardKey = `discard-guard-${guardSequence}`;
  let modalId = "";
  let modalReady = false;

  // Escape and the close button mean Stay, and both are inert while a write is
  // in flight so a pending save can never be closed out from under itself.
  const setPending = (pending: boolean) => {
    flow.saving = pending;
    if (!modalReady) return;
    modals.updateModal({ modalId, closeOnEscape: !pending, withCloseButton: !pending });
  };

  modalId = trackDialog((onClose) =>
    modals.open({
      title: DISCARD_TITLE,
      centered: true,
      closeOnClickOutside: false,
      onClose: () => {
        // Mantine already decided to close (Escape, the close button, or our
        // own `modals.close`); only an uncommitted close reports Stay. The
        // overlay entry is always released, so no layer leaks.
        if (!flow.saving && !flow.settled) {
          flow.settled = true;
          onStay?.();
        }
        onClose();
      },
      children: (
        <DiscardGuardBody
          key={guardKey}
          surfaceTitle={surfaceTitle}
          body={body}
          canSave={canSave}
          saveReason={saveReason}
          saveError={saveError}
          saveLabel={saveLabel}
          discardLabel={discardLabel}
          stayLabel={stayLabel}
          onSave={onSave}
          onDiscard={onDiscard}
          onStay={onStay}
          onReview={onReview}
          flow={flow}
          setPending={setPending}
          onClose={() => modals.close(modalId)}
        />
      ),
    }),
  );
  modalReady = true;

  return modalId;
}
