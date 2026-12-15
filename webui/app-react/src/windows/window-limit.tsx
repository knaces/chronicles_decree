// The `MAX_WINDOWS` overflow sheet (ui-integration-remediation R1.2 #7). The
// manager reports "limit" and calls `onLimit`; the layer answers here.
//
// The sheet stays inside the one dialog family: `confirm` owns the title, the
// Esc entry, and two labelled actions, and the third action ("Replace oldest")
// is a body action that closes the same modal. A refused dock keeps the sheet
// visible: the refusal re-shows it with a note, and a request that still cannot
// open re-fires the manager's own `onLimit` signal instead of being swallowed.

import { Button, Group, Stack, Text } from "@mantine/core";
import { modals } from "@mantine/modals";
import type { ReactElement } from "react";
import { confirm } from "../shell/dialogs";
import { MAX_WINDOWS } from "./window-geometry";
import type { WindowManager } from "./window-manager";
import { surfaceDefFor, surfaceTitle } from "./window-surface";

const WINDOW_LIMIT_TITLE = "Window limit";

export interface WindowLimitOptions {
  manager: WindowManager;
  /** The key whose `open` hit the cap. */
  key: string;
  /** Carried into a re-shown sheet when the previous attempt was refused. */
  note?: string;
}

function labelFor(key: string): string {
  const def = surfaceDefFor(key);
  return def ? surfaceTitle(def, key) : key;
}

function WindowLimitBody({
  requested,
  oldest,
  note,
  onReplace,
}: {
  requested: string;
  oldest: string;
  note?: string;
  onReplace(): void;
}): ReactElement {
  return (
    <Stack gap="xs">
      <Text size="sm">
        {`${MAX_WINDOWS} floating windows is the maximum this workspace keeps at once. Dock or replace "${oldest}" to open "${requested}".`}
      </Text>
      {note ? (
        <Text size="xs" c="dimmed" data-ui-window-limit-note>
          {note}
        </Text>
      ) : null}
      <Group justify="flex-end">
        <Button variant="default" data-ui-window-limit-replace onClick={onReplace}>
          Replace oldest
        </Button>
      </Group>
    </Stack>
  );
}

export function showWindowLimit({ manager, key, note }: WindowLimitOptions): void {
  const oldest = manager.snapshot().open[0];
  if (oldest === undefined) {
    console.warn(`windows: "${key}" hit the window cap with no oldest window to release`);
    return;
  }

  const holder = { id: "" };
  const close = () => {
    if (holder.id.length > 0) modals.close(holder.id);
  };

  // A request that still cannot open re-fires `onLimit`, so the sheet returns
  // with the manager's own signal instead of losing the attempt.
  const reopen = () => {
    manager.open(key);
  };

  const dockOldest = async () => {
    await manager.dock(oldest, "right");
    if (manager.snapshot().open.includes(oldest)) {
      showWindowLimit({
        manager,
        key,
        note: `"${labelFor(oldest)}" has unsaved work and was not docked.`,
      });
      return;
    }
    reopen();
  };

  const replaceOldest = async () => {
    close();
    await manager.close(oldest, { force: true });
    if (manager.snapshot().open.includes(oldest)) {
      showWindowLimit({
        manager,
        key,
        note: `"${labelFor(oldest)}" is still open; it could not be closed.`,
      });
      return;
    }
    reopen();
  };

  holder.id = confirm({
    title: WINDOW_LIMIT_TITLE,
    body: (
      <WindowLimitBody
        requested={labelFor(key)}
        oldest={labelFor(oldest)}
        note={note}
        onReplace={() => void replaceOldest()}
      />
    ),
    confirmLabel: "Dock oldest",
    cancelLabel: "Cancel",
    onConfirm: () => void dockOldest(),
  });
}
