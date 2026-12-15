// Settings page contract and the few transport-backed helpers pages share
// (ui-editor-shell.md 9.2.2, A-13/A-15/A-18). A page is a declaration, not a
// layout: it supplies `channels` + `render` (+ an optional destructive action)
// and the host owns the shell, nav, bounds, and the single action region.
//
// This module is the only place a page learns how to turn a `DraftController`
// into action-region props, how to reset one field to its shipped origin, and
// how to read the connection/seed pickers. Transport stays behind `apiJSON`;
// pages import nothing else for those concerns.

import { useState } from "react";
import type { ReactElement, ReactNode } from "react";
import { ActionIcon, Group, Text, Tooltip } from "@mantine/core";
import { IconRefresh } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { apiJSON } from "../api/http";
import type { ActionRegionDestructive, ActionRegionProps } from "../editor/action-region";
import { channelLabel } from "../editor/conflict";
import type { DraftController, DraftSaveError } from "../editor/draft-controller";
import type { DraftChannel } from "../editor/draft-controller";
import { requestLeave } from "../editor/leave-guard";
import type { EditorSurfaceId } from "../editor/editor-surface";
import type { HostContext } from "../host/host-boot";
import type {
  SettingsSaveModel,
  SettingsTabEntry,
  SettingsTabId,
} from "./tab-map";

/** The raw `GET /defaults` body; a page narrows the slices it reads. */
export type DefaultsPayload = Record<string, unknown>;

/** What every page module receives; the host resolves all of it. */
export interface SettingsPageContext {
  uiId: string;
  isAdmin: boolean;
  entry: SettingsTabEntry;
  /** `settings:<tab>` */
  surfaceId: EditorSurfaceId;
  defaults: DefaultsPayload;
  /** rows + UIStateClient (the theme channel needs the latter). */
  host: HostContext;
}

/** One page declaration (E-02): no footer, no header, no width. */
export interface SettingsPageDef {
  id: SettingsTabId;
  title: string;
  /** `[]` for a command/readonly page; one entry per save unit otherwise. */
  channels?(ctx: SettingsPageContext): DraftChannel<unknown>[];
  destructive?(
    ctx: SettingsPageContext,
    draft: DraftController,
  ): ActionRegionDestructive | undefined;
  render(ctx: SettingsPageContext, draft: DraftController): ReactNode;
}

/** The file contract discovered by `settings/page-registry.ts`. */
export type SettingsPageModule = { page: SettingsPageDef };

export interface ActionRegionFactoryOptions {
  saveModel: SettingsSaveModel;
  title: string;
  destructive?: ActionRegionDestructive;
}

/**
 * The footer's error line. A two-channel surface names the failing channel
 * (`"History: ..."`), so a partial save never reads as an anonymous failure
 * (state coverage "Partial channel save"); single-channel pages keep the bare
 * message.
 */
function saveErrorText(
  error: DraftSaveError,
  multiChannel: boolean,
): { message: string; requestId?: string } {
  const message = multiChannel
    ? `${channelLabel(error.channelId)}: ${error.message}`
    : error.message;
  return error.requestId === undefined ? { message } : { message, requestId: error.requestId };
}

/**
 * The one mapping from a draft + tab-map save model to the action region. Dirty,
 * saving, invalid count, conflict, and retry all read the controller; nothing
 * here compares values or writes a token. `command`/`readonly` produce a footer
 * with no Save and no Cancel (A-13).
 */
export function actionRegionProps(
  surfaceId: string,
  draft: DraftController,
  opts: ActionRegionFactoryOptions,
): ActionRegionProps {
  const invalidCount = Object.values(draft.fieldErrors).reduce(
    (total, fields) => total + Object.keys(fields).length,
    0,
  );
  const conflictId = draft.conflict?.channelId;
  const saveError = draft.saveError;
  // A merged tab's channels are the top-level form keys; more than one means a
  // partial failure has to say which channel failed.
  const multiChannel = Object.keys(draft.values).length > 1;

  const props: ActionRegionProps = {
    surfaceTitle: opts.title,
    state: draft.status,
    dirty: draft.isDirty,
    saving: draft.saving,
    canSave: draft.canSave,
    mode: opts.saveModel,
    invalidCount,
    error: saveError === null ? null : saveErrorText(saveError, multiChannel),
    conflict: draft.conflict !== null,
    ...(opts.destructive ? { destructive: opts.destructive } : {}),
    onSave: () => {
      void draft.save();
    },
    onRetry: () => {
      void draft.save();
    },
    onReview: () => {
      void draft.form.validate();
    },
    onCancel: () => {
      void requestLeave(surfaceId, () => {
        draft.discard();
      });
    },
  };
  if (conflictId !== undefined) {
    props.onReload = () => {
      void draft.reloadChannel(conflictId);
    };
    props.onOverwrite = () => {
      void draft.overwrite(conflictId);
    };
  }
  return props;
}

export interface OverrideFieldProps {
  label: ReactNode;
  /** Seed units, e.g. `["image"]`; empty means every unit (server rule). */
  ids: readonly string[];
  /** Unit -> dotted leaves; an empty list means every leaf of that unit. */
  fields: Readonly<Record<string, readonly string[]>>;
  disabled?: boolean;
  /** Runs after a successful reset so the page can reload its channel. */
  onReset?(): void;
}

/**
 * Per-field "reset to shipped" (ui-editor-shell.md 5.5, 4.11). A command, not a
 * draft: it writes immediately through `POST /profile/seeds/reimport` with
 * `mode: "accept"` and reports a failure inline instead of dropping it. The
 * global seed-reimport block of the Lit UI is gone; every reset lives on the
 * field it resets.
 */
export function OverrideField({
  label,
  ids,
  fields,
  disabled = false,
  onReset,
}: OverrideFieldProps): ReactElement {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reset = (): void => {
    if (pending || disabled) return;
    setPending(true);
    setError(null);
    void (async () => {
      try {
        await apiJSON<unknown>("/profile/seeds/reimport", {
          method: "POST",
          body: { ids: [...ids], fields, mode: "accept" },
        });
        onReset?.();
      } catch (failure) {
        setError(
          failure instanceof Error && failure.message !== ""
            ? failure.message
            : "The reset failed.",
        );
      } finally {
        setPending(false);
      }
    })();
  };

  return (
    <Group gap="xs" wrap="nowrap" align="center" data-ui-override-field>
      <div style={{ flex: "1 1 auto", minWidth: 0 }}>{label}</div>
      <Tooltip label="Reset to shipped" withArrow>
        <ActionIcon
          aria-label="Reset to shipped"
          variant="subtle"
          size="sm"
          loading={pending}
          disabled={disabled || pending}
          onClick={reset}
          data-ui-override-reset
        >
          <IconRefresh size={14} stroke={1.5} />
        </ActionIcon>
      </Tooltip>
      {error ? (
        <Text size="xs" c="red" role="alert" data-ui-override-error>
          {error}
        </Text>
      ) : null}
    </Group>
  );
}

/** One `GET /connections` row, shape-tolerant (`{ connections?: unknown[] }`). */
export interface ConnectionRow {
  id: number;
  name: string;
  [key: string]: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Connection-role pickers read this; the list is authoritative for labels. */
export function useConnections() {
  return useQuery({
    queryKey: ["connections"],
    queryFn: async (): Promise<ConnectionRow[]> => {
      const body: unknown = await apiJSON("/connections");
      const raw =
        isRecord(body) && Array.isArray(body.connections) ? body.connections : [];
      const rows: ConnectionRow[] = [];
      for (const item of raw) {
        if (!isRecord(item)) continue;
        const id = typeof item.id === "number" ? item.id : Number(item.id);
        if (!Number.isFinite(id)) continue;
        rows.push({
          ...item,
          id,
          name: typeof item.name === "string" ? item.name : String(id),
        });
      }
      return rows;
    },
  });
}

/** The raw `GET /profile/seeds` body; the page decides what to render. */
export type ProfileSeedsPayload = Record<string, unknown>;

export function useProfileSeeds() {
  return useQuery({
    queryKey: ["profile", "seeds"],
    queryFn: () => apiJSON<ProfileSeedsPayload>("/profile/seeds"),
  });
}
