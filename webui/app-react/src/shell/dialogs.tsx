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
  title?: string;
  body?: ReactNode;
  /** Save is omitted when the caller has no save path. */
  onSave?: () => void;
  onDiscard: () => void;
  onStay?: () => void;
}

const DISCARD_TITLE = "Unsaved changes";
const DISCARD_BODY =
  "Your edits are not saved. Save them to keep the work, discard them to lose it, or stay on this page.";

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

function DiscardGuardBody({
  body,
  onSave,
  onDiscard,
  onStay,
  onClose,
}: {
  body: ReactNode;
  onSave?: () => void;
  onDiscard: () => void;
  onStay?: () => void;
  onClose(): void;
}): ReactElement {
  return (
    <Stack gap="sm">
      <DialogBody body={body} />
      <Group justify="flex-end" gap="sm">
        <Button
          variant="default"
          onClick={() => {
            onStay?.();
            onClose();
          }}
          data-ui-dialog-stay
        >
          Stay
        </Button>
        {onSave ? (
          <Button
            variant="default"
            onClick={() => {
              onSave();
              onClose();
            }}
            data-ui-dialog-save
          >
            Save
          </Button>
        ) : null}
        <Button
          color="red"
          onClick={() => {
            onDiscard();
            onClose();
          }}
          data-ui-dialog-discard
        >
          Discard
        </Button>
      </Group>
    </Stack>
  );
}

export function discardGuard(options: DiscardGuardOptions): string {
  const {
    title = DISCARD_TITLE,
    body = DISCARD_BODY,
    onSave,
    onDiscard,
    onStay,
  } = options;
  let modalId = "";

  modalId = trackDialog((onClose) =>
    modals.open({
      title,
      centered: true,
      closeOnClickOutside: false,
      onClose,
      children: (
        <DiscardGuardBody
          body={body}
          onSave={onSave}
          onDiscard={onDiscard}
          onStay={onStay}
          onClose={() => modals.close(modalId)}
        />
      ),
    }),
  );

  return modalId;
}
