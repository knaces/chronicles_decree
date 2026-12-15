// The one action region (ui-editor-shell.md 4.2, E-01/E-02; A-20/RM-5). Every
// editor surface renders exactly one `[data-ui-action-region]`, and it is
// rendered by the shell, never by a page. Left: save status, the secondary
// command slot, divider, destructive text action. Right: Cancel only while
// dirty, then the one filled Save. Above: an inline Alert for save error /
// validation summary / conflict -- never a toast.
//
// `secondary` is the only owner of Test/Duplicate/Export/Reset: it is a
// fixed-height, single-row slot inside the left cluster (never a second bar),
// renders in every mode, and below the 560px editor container collapses into an
// overflow menu through the same CSS pattern the destructive action uses.
//
// Saving is a latch: while `saving` the button is disabled (Mantine also
// disables a loading button), so a second click cannot start a second write.
// The destructive action is subtle and text, never a second filled button.

import type { ReactElement, ReactNode } from "react";
import { useEffect, useRef } from "react";
import { ActionIcon, Alert, Button, Divider, Group, Menu, Stack, Text } from "@mantine/core";
import { IconAlertTriangle, IconDotsVertical, IconRefresh } from "@tabler/icons-react";
import { announce } from "../a11y/announcer";
import { ErrorBlock } from "../panels/state-blocks";
import type { SaveState } from "./types";

export interface ActionRegionDestructive {
  label: string;
  onClick(): void;
  disabled?: boolean;
}

/** The form model of a surface (ui-editor-shell.md 12.1 A-13). */
export type ActionRegionMode = "draft" | "command" | "readonly";

export interface ActionRegionProps {
  surfaceTitle: string;
  state: SaveState;
  dirty: boolean;
  saving: boolean;
  canSave: boolean;
  /** Defaults to `draft`; `command`/`readonly` render no Save and no Cancel. */
  mode?: ActionRegionMode;
  invalidCount?: number;
  error?: { message: string; requestId?: string } | null;
  conflict?: boolean;
  destructive?: ActionRegionDestructive;
  /**
   * Secondary commands (Test, Duplicate, Export, Reset) rendered inside the left
   * cluster before the divider. One row, no wrap: an entry that does not fit is
   * reached through the compact overflow menu, never a second action bar.
   */
  secondary?: ReactNode;
  onSave(): void;
  onCancel?(): void;
  onRetry?(): void;
  onReload?(): void;
  onOverwrite?(): void;
  onReview?(): void;
}

/** The one status mapping. `invalid` keeps the dirty copy; its Alert carries
 * the field count. */
const SAVE_LABELS: Record<SaveState, string> = {
  clean: "All changes saved",
  dirty: "Unsaved changes",
  saving: "Saving...",
  saved: "Saved",
  error: "Not saved",
  conflict: "Changed elsewhere",
  invalid: "Unsaved changes",
};

const DOT_COLORS: Record<SaveState, string> = {
  clean: "var(--ui-muted)",
  dirty: "var(--ui-accent)",
  saving: "var(--ui-accent)",
  saved: "var(--ui-success)",
  error: "var(--ui-danger)",
  conflict: "var(--ui-danger)",
  invalid: "var(--ui-accent)",
};

export interface SaveStatusProps {
  state: SaveState;
}

/** Dot + text. Exported because the window title bar shows the same status. */
export function SaveStatus({ state }: SaveStatusProps): ReactElement {
  return (
    <Group gap={6} wrap="nowrap" style={{ minWidth: 0 }} data-ui-save-status={state}>
      <span
        aria-hidden
        data-ui-save-dot
        style={{
          flex: "none",
          width: 8,
          height: 8,
          borderRadius: "50%",
          background: DOT_COLORS[state],
        }}
      />
      <Text size="xs" c="dimmed" truncate data-ui-save-label>
        {SAVE_LABELS[state]}
      </Text>
    </Group>
  );
}

/**
 * The compact (< 560px container) destructive entry. `EditorShell` renders the
 * returned items in the header overflow Menu; `EDITOR_CSS` hides the trigger
 * above 560px and hides the footer destructive below it.
 */
export function destructiveOverflowItems(
  destructive: ActionRegionDestructive,
): ReactElement[] {
  return [
    <Menu.Item
      key="destructive"
      color="red"
      disabled={destructive.disabled}
      onClick={destructive.onClick}
      data-ui-overflow-destructive
    >
      {destructive.label}
    </Menu.Item>,
  ];
}

function ErrorAlert({
  message,
  requestId,
  onRetry,
}: {
  message: string;
  requestId?: string;
  onRetry?(): void;
}): ReactElement {
  // The state kit's error block already owns the request-id + copy + Retry
  // row; the footer only sets `minHeight` to 0 to keep the strip compact.
  return (
    <div data-ui-alert="error">
      <ErrorBlock
        title="Not saved"
        message={message}
        requestId={requestId}
        retry={onRetry}
        retryLabel="Retry"
        minHeight={0}
      />
    </div>
  );
}

function ConflictAlert({
  onReload,
  onOverwrite,
}: {
  onReload?(): void;
  onOverwrite?(): void;
}): ReactElement {
  return (
    <Alert
      color="orange"
      variant="light"
      icon={<IconRefresh size={16} />}
      title="Changed elsewhere"
      data-ui-alert="conflict"
    >
      <Group justify="space-between" wrap="nowrap" gap="sm">
        <Text size="sm">This item was changed in another window.</Text>
        <Group gap="xs" wrap="nowrap">
          {onReload ? (
            <Button
              size="compact-sm"
              variant="default"
              onClick={onReload}
              data-ui-reload
            >
              Reload
            </Button>
          ) : null}
          {onOverwrite ? (
            <Button
              size="compact-sm"
              variant="light"
              color="orange"
              onClick={onOverwrite}
              data-ui-overwrite
            >
              Overwrite
            </Button>
          ) : null}
        </Group>
      </Group>
    </Alert>
  );
}

function InvalidAlert({
  count,
  onReview,
}: {
  count: number;
  onReview?(): void;
}): ReactElement {
  return (
    <Alert
      color="yellow"
      variant="light"
      icon={<IconAlertTriangle size={16} />}
      title="Validation"
      data-ui-alert="invalid"
    >
      <Group justify="space-between" wrap="nowrap" gap="sm">
        <Text size="sm" data-ui-invalid-summary>
          {`${count} ${count === 1 ? "field needs" : "fields need"} attention`}
        </Text>
        {onReview ? (
          <Button
            size="compact-sm"
            variant="light"
            color="yellow"
            onClick={onReview}
            data-ui-review
          >
            Review
          </Button>
        ) : null}
      </Group>
    </Alert>
  );
}

export function ActionRegion({
  surfaceTitle,
  state,
  dirty,
  saving,
  canSave,
  mode = "draft",
  invalidCount = 0,
  error,
  conflict = false,
  destructive,
  secondary,
  onSave,
  onCancel,
  onRetry,
  onReload,
  onOverwrite,
  onReview,
}: ActionRegionProps): ReactElement {
  // One Alert slot: a write failure outranks a conflict, which outranks the
  // validation summary. Two channels never stack two error banners.
  let alert: ReactNode = null;
  if (error) {
    alert = (
      <ErrorAlert message={error.message} requestId={error.requestId} onRetry={onRetry} />
    );
  } else if (conflict) {
    alert = <ConflictAlert onReload={onReload} onOverwrite={onOverwrite} />;
  } else if (invalidCount > 0) {
    alert = <InvalidAlert count={invalidCount} onReview={onReview} />;
  }

  const save = (): void => {
    if (saving || !canSave) return;
    onSave();
  };

  // A-13: a command/readonly row gets the footer without a fabricated Save. The
  // command model keeps the left slot for its inline result, never a dirty dot.
  const isDraft = mode === "draft";

  // Save outcomes are the only status edges announced from the footer: the
  // inline Alert carries the detail for sighted users, and a mounted surface
  // over a settled state stays silent (`previousStatus` starts at the mount
  // status). Released/dirty/saving/conflict/invalid speak nothing.
  const previousStatus = useRef<SaveState>(state);
  useEffect(() => {
    const previous = previousStatus.current;
    previousStatus.current = state;
    if (previous === state) return;
    const key = `save:${surfaceTitle}`;
    if (state === "saved") {
      announce("Saved", { key });
      return;
    }
    if (state !== "error") return;
    let message = "Save failed";
    const detail = error?.message.trim() ?? "";
    if (detail !== "") message += `: ${detail}`;
    const requestId = error?.requestId?.trim() ?? "";
    if (requestId !== "") message += ` (request ${requestId})`;
    announce(message, { key, politeness: "assertive" });
  }, [state, error, surfaceTitle]);

  return (
    <footer
      data-ui-action-region
      data-ui-action-mode={mode}
      data-ui-save-state={state}
      data-ui-dirty={isDraft && dirty ? "true" : "false"}
      aria-label={`${surfaceTitle} actions`}
    >
      {alert}
      <Group justify="space-between" wrap="nowrap" gap="sm" data-ui-action-row>
        <Group gap="sm" wrap="nowrap" style={{ minWidth: 0 }} data-ui-action-left>
          {isDraft ? <SaveStatus state={state} /> : null}
          {mode === "command" ? (
            <div data-ui-command-status style={{ minWidth: 0 }} />
          ) : null}
          {secondary ? (
            <>
              <Group
                gap="xs"
                wrap="nowrap"
                style={{ minWidth: 0, overflow: "hidden" }}
                data-ui-action-secondary
              >
                {secondary}
              </Group>
              <Menu withinPortal position="bottom-start" shadow="md">
                <Menu.Target>
                  <ActionIcon
                    aria-label="More actions"
                    variant="subtle"
                    size="sm"
                    data-ui-action-secondary-overflow
                  >
                    <IconDotsVertical size={16} stroke={1.5} />
                  </ActionIcon>
                </Menu.Target>
                <Menu.Dropdown>
                  <Stack gap={4} data-ui-action-secondary-items>
                    {secondary}
                  </Stack>
                </Menu.Dropdown>
              </Menu>
            </>
          ) : null}
          {destructive ? <Divider orientation="vertical" data-ui-action-divider /> : null}
          {destructive ? (
            <Button
              size="compact-sm"
              variant="subtle"
              color="red"
              disabled={destructive.disabled}
              onClick={destructive.onClick}
              data-ui-action-destructive
            >
              {destructive.label}
            </Button>
          ) : null}
        </Group>
        {isDraft ? (
          <Group gap="sm" wrap="nowrap" data-ui-action-right>
            {dirty && onCancel ? (
              <Button
                size="compact-sm"
                variant="default"
                onClick={onCancel}
                data-ui-cancel
              >
                Cancel
              </Button>
            ) : null}
            <Button
              size="compact-sm"
              variant="filled"
              loading={saving}
              disabled={!canSave || saving}
              onClick={save}
              data-ui-save
            >
              Save
            </Button>
          </Group>
        ) : null}
      </Group>
    </footer>
  );
}
