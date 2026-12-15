// The connections navigator (ui-collections-guided.md 6.2): Secrets and APIs
// side by side on top, Connections below, one internal scroll owner per panel,
// and the `Cache (N)` grouping toggle in the Connections header.
//
// Selection is the shell's typed key (`secret:<name>`, `api:<id>`,
// `connection:<id>`, plus the three `new` variants); a cache member resolves to
// `connection:<id>`. Every user selection goes through the caller's `onSelect`,
// which the surface wraps in P4A's switch guard (path 14). Under a 760px
// container the navigator collapses to one section Select plus one list; the
// section picker is disabled while the open detail is dirty and says why.
//
// The cache toggle is session-only state. A failed cache-groups read keeps the
// list ungrouped and shows the inline error; grouping is never invented
// client-side.

import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactElement, ReactNode } from "react";
import { Alert, Select, Stack, Text } from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";
import { copyConnection, deleteAPI, deleteConnection, deleteSecret } from "../../../api/entities";
import type { API, Connection } from "../../../api/entities";
import { CollectionRow } from "../../../collections/collection-row";
import { COLLECTION_CONTAINER_BREAKPOINT } from "../../../collections/collection-workspace";
import { nextSelectionAfterDelete } from "../../../collections/selection";
import type { CollectionSelection } from "../../../collections/selection";
import { requestSwitch } from "../../../editor/leave-guard";

import { confirm } from "../../../shell/dialogs";
import { ErrorBlock } from "../../../panels/state-blocks";
import { CONNECTION_TYPE_OPTIONS } from "../../options";
import { cacheSections, groupCaption, useCacheGroups } from "./cache-grouping";
import type { CacheSection } from "./cache-grouping";
import { DefaultsPopover, PROFILE_DEFAULT_LABELS, PROFILE_DEFAULT_ROLE_ORDER, profileConnectionDefaults } from "./defaults-popover";
import type { ProfileDefaultValues, ProfileDefaultRole } from "./defaults-popover";
import {
  CacheHeader,
  ConnectionRowView,
  CreateRow,
  NavigatorPanel,
  PanelEmpty,
  PanelRows,
} from "./panel";
import type { PanelRow, PanelSortSpec } from "./panel";
import {
  connectionsChanged,
  notifyCreated,
  useApiList,
  useConnectionList,
  useSecretList,
  useUserProfile,
} from "./queries";
import {
  API_SORTS,
  CONNECTION_SORTS,
  NEW_SELECTION,
  ROW_HEIGHT,
  SECRET_SORTS,
  apiLabel,
  apiRow,
  connectionRow,
  filterActive,
  filterApiRows,
  filterConnectionRows,
  filterSecretRows,
  isCreateKey,
  rowKey,
  secretRow,
  selectionId,
  selectionKind,
  sortApiRows,
  sortConnectionRows,
  sortSecretRows,
} from "./rows";
import type { ApiRow, ConnectionRow, PanelKind, SecretRow } from "./rows";

/** The collapsed (under 760) navigator value: one section per kind. */
export const SECTION_OPTIONS: readonly { value: PanelKind; label: string }[] = [
  { value: "secret", label: "Secrets" },
  { value: "api", label: "APIs" },
  { value: "connection", label: "Connections" },
];

const CREATE_LABELS: Record<PanelKind, string> = {
  secret: "New secret",
  api: "New provider endpoint",
  connection: "New connection",
};

export interface ConnectionsNavigatorProps {
  surfaceId: string;
  selection: CollectionSelection;
  /** Guarded by the surface (P4A switch guard); null returns to no selection. */
  onSelect(key: string | null): void;
  /** Test/host override; production measures the workspace container. */
  compact?: boolean;
}

function messageOf(error: unknown): string {
  if (error instanceof Error && error.message !== "") return error.message;
  return "The action failed.";
}

/**
 * Measures the enclosing collection workspace: the CSS collapse and this
 * navigator must agree on 760. An unmeasured container (0) is not compact, so a
 * host that never lays out (tests, SSR) still sees the desktop navigator.
 */
function useWorkspaceCompact(ref: React.RefObject<HTMLDivElement | null>): boolean {
  const [state, setState] = useState<{ width: number; forced: boolean }>({
    width: 0,
    forced: false,
  });
  useEffect(() => {
    const root = ref.current?.closest("[data-ui-collection-workspace]");
    if (!(root instanceof HTMLElement)) return;
    const apply = (): void => {
      setState({
        width: root.clientWidth,
        forced: root.getAttribute("data-collection-compact") === "true",
      });
    };
    apply();
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(apply);
    observer.observe(root);
    return () => observer.disconnect();
  }, [ref]);
  return state.forced || (state.width > 0 && state.width < COLLECTION_CONTAINER_BREAKPOINT);
}

function sortSpec(
  id: string,
  options: PanelSortSpec["options"],
  set: (id: string) => void,
): PanelSortSpec {
  return { options, activeId: id, onChange: set };
}

function confirmed(title: string, body: string, run: () => Promise<void>, fail: (message: string) => void): void {
  confirm({
    title,
    body,
    confirmLabel: "Delete",
    destructive: true,
    onConfirm: () => {
      void run().catch((error: unknown) => fail(messageOf(error)));
    },
  });
}

/** Delete-secret command, shared by the row kebab and the detail header. */
export function commandDeleteSecret(name: string, fail: (message: string) => void): void {
  confirmed(
    "Delete secret",
    `Delete secret "${name}"? An API that still uses it will refuse the delete.`,
    async () => {
      await deleteSecret(name);
      connectionsChanged();
    },
    fail,
  );
}

/** Delete-API command; the server refuses while connections still reference it. */
export function commandDeleteApi(api: API, fail: (message: string) => void): void {
  confirmed(
    "Delete provider endpoint",
    `Delete "${api.name || api.protocol}"? Its connections must be removed first.`,
    async () => {
      await deleteAPI(api.id);
      connectionsChanged();
    },
    fail,
  );
}

/** Delete-connection command; the selection is pruned by the navigator. */
export function commandDeleteConnection(
  connection: Connection,
  fail: (message: string) => void,
): void {
  confirmed(
    "Delete connection",
    `Delete connection "${connection.name}"? Chats that used it fall back to another connection.`,
    async () => {
      await deleteConnection(connection.id);
      connectionsChanged();
    },
    fail,
  );
}

/** Duplicate command: a create with the `COPY` name, then select the copy. */
export function commandCopyConnection(
  connection: Connection,
  fail: (message: string) => void,
): void {
  void copyConnection(connection.id, `${connection.name} COPY`)
    .then((saved) => {
      notifyCreated({ kind: "connection", key: `connection:${saved.id}`, created: true });
    })
    .catch((error: unknown) => fail(messageOf(error)));
}

export function ConnectionsNavigator(props: ConnectionsNavigatorProps): ReactElement {
  const { surfaceId, selection, onSelect, compact: compactOverride } = props;
  const secretsQuery = useSecretList();
  const apisQuery = useApiList();
  const connectionsQuery = useConnectionList();
  const profileQuery = useUserProfile();
  const groups = useCacheGroups(connectionsQuery.dataUpdatedAt);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const measuredCompact = useWorkspaceCompact(rootRef);
  const compact = compactOverride ?? measuredCompact;

  const [secretQuery, setSecretQuery] = useState("");
  const [secretSort, setSecretSort] = useState("name");
  const [apiQuery, setApiQuery] = useState("");
  const [apiSort, setApiSort] = useState("name");
  const [connectionQuery, setConnectionQuery] = useState("");
  const [connectionType, setConnectionType] = useState("");
  const [connectionSort, setConnectionSort] = useState("name");
  const [cacheGrouped, setCacheGrouped] = useState(false);
  const [section, setSection] = useState<PanelKind>(() => selectionKind(selection) ?? "connection");
  const [actionError, setActionError] = useState<string | null>(null);

  const secrets = secretsQuery.data ?? [];
  const apis = apisQuery.data ?? [];
  const connections = connectionsQuery.data ?? [];

  const profileDefaults: ProfileDefaultValues = useMemo(
    () => profileConnectionDefaults(profileQuery.data?.config),
    [profileQuery.data],
  );

  // Follow the selection's kind so a compact switch never hides the open row.
  useEffect(() => {
    const kind = selectionKind(selection);
    if (kind !== null) setSection(kind);
  }, [selection]);

  const secretInUse = useMemo(() => {
    const used = new Set<string>();
    for (const api of apis) {
      const name = api.config?.secret_name;
      if (typeof name === "string" && name !== "") used.add(name);
    }
    return used;
  }, [apis]);

  const connectionCountByApi = useMemo(() => {
    const counts = new Map<number, number>();
    for (const connection of connections) {
      counts.set(connection.api_id, (counts.get(connection.api_id) ?? 0) + 1);
    }
    return counts;
  }, [connections]);

  const apiById = useMemo(() => new Map(apis.map((api) => [api.id, api])), [apis]);
  const connectionById = useMemo(
    () => new Map(connections.map((connection) => [connection.id, connection])),
    [connections],
  );

  const secretRows: SecretRow[] = useMemo(
    () =>
      sortSecretRows(
        filterSecretRows(
          secrets.map((secret) => secretRow(secret, secretInUse.has(secret.name))),
          secretQuery,
        ),
        secretSort,
      ),
    [secrets, secretInUse, secretQuery, secretSort],
  );
  const apiRows: ApiRow[] = useMemo(
    () =>
      sortApiRows(
        filterApiRows(
          apis.map((api) => apiRow(api, connectionCountByApi.get(api.id) ?? 0)),
          apiQuery,
        ),
        apiSort,
      ),
    [apis, connectionCountByApi, apiQuery, apiSort],
  );
  const connectionRows: ConnectionRow[] = useMemo(
    () =>
      sortConnectionRows(
        filterConnectionRows(
          connections.map((connection) => {
            const roles: ProfileDefaultRole[] = PROFILE_DEFAULT_ROLE_ORDER.filter(
              (role) => profileDefaults[role] === connection.id,
            );
            return connectionRow(connection, {
              api: apiLabel(apiById.get(connection.api_id), connection.api_id),
              isDefault: roles.length > 0,
              defaultRoles: roles.map((role) => PROFILE_DEFAULT_LABELS[role]),
            });
          }),
          connectionQuery,
          connectionType,
        ),
        connectionSort,
      ),
    [connections, apiById, profileDefaults, connectionQuery, connectionType, connectionSort],
  );

  const selectedKind = selectionKind(selection);
  const selectedId =
    selection === null || selectedKind === null || isCreateKey(selection)
      ? null
      : selectionId(selection);

  const connected = cacheGrouped && groups.error === null && groups.groups.length > 0;
  const selectedConnectionId =
    selectedKind === "connection" && selectedId !== null ? Number(selectedId) : null;
  const sections = useMemo(
    () =>
      connected
        ? cacheSections(connectionRows, groups.groups, selectedConnectionId)
        : [],
    [connected, connectionRows, groups.groups, selectedConnectionId],
  );
  const groupedRows = useMemo(() => {
    const map = new Map<string, ConnectionRow>();
    for (const sectionEntry of sections) {
      if (sectionEntry.kind === "member") map.set(String(sectionEntry.row.id), sectionEntry.row);
    }
    return map;
  }, [sections]);

  const selectRow = (kind: PanelKind, id: string): void => {
    if (id === "new") {
      onSelect(NEW_SELECTION[kind]);
      return;
    }
    onSelect(kind === "secret" ? rowKey("secret", id) : rowKey(kind, Number(id)));
  };

  // Selection pruning after a delete: the missing row hands the selection to a
  // neighbour, never re-pointing the open editor at a different entity kind.
  useEffect(() => {
    if (selection === null || isCreateKey(selection)) return;
    const kind = selectionKind(selection);
    if (kind === null) return;
    const id = selectionId(selection);
    let rows: { id: string }[] | null = null;
    if (kind === "secret" && secretsQuery.data !== undefined) {
      rows = secrets.map((secret) => ({ id: secret.name }));
    } else if (kind === "api" && apisQuery.data !== undefined) {
      rows = apis.map((api) => ({ id: String(api.id) }));
    } else if (kind === "connection" && connectionsQuery.data !== undefined) {
      rows = connections.map((connection) => ({ id: String(connection.id) }));
    }
    if (rows === null || rows.some((row) => row.id === id)) return;
    onSelect(nextSelectionAfterDelete(rows, kind, id));
  }, [selection, secrets, apis, connections, onSelect, secretsQuery.data, apisQuery.data, connectionsQuery.data]);

  const removeSecret = (name: string): void => {
    setActionError(null);
    commandDeleteSecret(name, setActionError);
  };

  const removeApi = (api: API): void => {
    setActionError(null);
    commandDeleteApi(api, setActionError);
  };

  const removeConnection = (connection: Connection): void => {
    setActionError(null);
    commandDeleteConnection(connection, setActionError);
  };

  const duplicateConnection = (connection: Connection): void => {
    setActionError(null);
    commandCopyConnection(connection, setActionError);
  };

  const addRow = (kind: PanelKind, height: 56 | 60): PanelRow => ({
    key: `new:${kind}`,
    kind: "row",
    height,
    rowId: "new",
  });

  const secretSlots: PanelRow[] = [
    ...(secretRows.length > 0 ? [addRow("secret", ROW_HEIGHT.secret)] : []),
    ...secretRows.map((row): PanelRow => ({ key: row.key, kind: "row", height: ROW_HEIGHT.secret, rowId: row.name })),
  ];
  const apiSlots: PanelRow[] = [
    ...(apiRows.length > 0 ? [addRow("api", ROW_HEIGHT.api)] : []),
    ...apiRows.map((row): PanelRow => ({ key: row.key, kind: "row", height: ROW_HEIGHT.api, rowId: String(row.id) })),
  ];
  const flatConnectionSlots: PanelRow[] = [
    ...(connectionRows.length > 0 ? [addRow("connection", ROW_HEIGHT.connection)] : []),
    ...connectionRows.map((row): PanelRow => ({
      key: row.key,
      kind: "row",
      height: ROW_HEIGHT.connection,
      rowId: String(row.id),
    })),
  ];
  const cacheSlots: PanelRow[] = sections.map((sectionEntry): PanelRow => {
    if (sectionEntry.kind === "member") {
      return {
        key: `member:${sectionEntry.row.id}`,
        kind: "row",
        height: ROW_HEIGHT.connection,
        rowId: String(sectionEntry.row.id),
      };
    }
    return { key: `${sectionEntry.kind}:${sectionEntry.key}`, kind: "header", height: 60 };
  });

  const renderCreateRow = (kind: PanelKind, height: 56 | 60): ((id: string, selected: boolean, tabIndex: number) => ReactNode) => {
    return (id, selected, tabIndex) =>
      id === "new" ? (
        <CreateRow
          title={CREATE_LABELS[kind]}
          selected={selected}
          height={height}
          tabIndex={tabIndex}
          onActivate={() => selectRow(kind, "new")}
        />
      ) : null;
  };

  const renderSecretRow = (id: string, selected: boolean, tabIndex: number): ReactNode => {
    if (id === "new") return renderCreateRow("secret", ROW_HEIGHT.secret)(id, selected, tabIndex);
    const row = secretRows.find((entry) => entry.name === id);
    if (!row) return null;
    return (
      <CollectionRow
        id={row.name}
        title={row.name}
        meta={row.meta}
        selected={selected}
        rowHeight={56}
        tabIndex={tabIndex}
        onActivate={() => selectRow("secret", row.name)}
        actions={[{ label: "Delete", onClick: () => removeSecret(row.name) }]}
      />
    );
  };

  const renderApiRow = (id: string, selected: boolean, tabIndex: number): ReactNode => {
    if (id === "new") return renderCreateRow("api", ROW_HEIGHT.api)(id, selected, tabIndex);
    const row = apiRows.find((entry) => String(entry.id) === id);
    const api = apiById.get(Number(id));
    if (!row || !api) return null;
    return (
      <CollectionRow
        id={String(row.id)}
        title={row.title}
        meta={row.meta}
        selected={selected}
        rowHeight={56}
        tabIndex={tabIndex}
        onActivate={() => selectRow("api", String(row.id))}
        actions={[{ label: "Delete", onClick: () => removeApi(api) }]}
      />
    );
  };

  const renderConnectionRow = (id: string, selected: boolean, tabIndex: number): ReactNode => {
    if (id === "new") {
      return renderCreateRow("connection", ROW_HEIGHT.connection)(id, selected, tabIndex);
    }
    const row = (connected ? groupedRows.get(id) : undefined) ??
      connectionRows.find((entry) => String(entry.id) === id);
    const connection = connectionById.get(Number(id));
    if (!row || !connection) return null;
    return (
      <ConnectionRowView
        row={row}
        selected={selected}
        tabIndex={tabIndex}
        onActivate={() => selectRow("connection", id)}
        leading={<DefaultsPopover connection={connection} defaults={profileDefaults} />}
        actions={[
          { label: "Copy", onClick: () => duplicateConnection(connection) },
          { label: "Delete", onClick: () => removeConnection(connection) },
        ]}
      />
    );
  };

  const renderHeader = (row: PanelRow): ReactNode => {
    const sectionEntry = sections.find(
      (entry) => `${entry.kind}:${entry.key}` === row.key,
    ) as CacheSection | undefined;
    if (!sectionEntry || sectionEntry.kind === "member") return null;
    if (sectionEntry.kind === "variant") {
      return (
        <CacheHeader
          id={sectionEntry.key}
          title={sectionEntry.label}
          {...(sectionEntry.separate ? { badge: "separate cache" } : {})}
        />
      );
    }
    return (
      <CacheHeader
        id={sectionEntry.key}
        title={sectionEntry.model}
        caption={
          sectionEntry.key === "ungrouped"
            ? "not in a cache group"
            : groupCaption(sectionEntry)
        }
      />
    );
  };

  const cacheToggle = (
    <Text
      component="button"
      type="button"
      size="xs"
      role="switch"
      aria-checked={cacheGrouped ? "true" : "false"}
      aria-label="Group by cache"
      disabled={groups.groups.length === 0}
      data-ui-cache-toggle
      data-ui-cache-count={groups.groups.length}
      data-ui-cache-disabled={groups.groups.length === 0 ? "true" : "false"}
      onClick={() => {
        if (groups.groups.length === 0) return;
        setCacheGrouped((current) => !current);
      }}
      style={{
        border: "none",
        background: cacheGrouped ? "var(--ui-accent-soft)" : "transparent",
        color: groups.groups.length === 0 ? "var(--ui-muted)" : "inherit",
        cursor: groups.groups.length === 0 ? "default" : "pointer",
        padding: "0 4px",
        borderRadius: 4,
        opacity: groups.groups.length === 0 ? 0.5 : 1,
        whiteSpace: "nowrap",
      }}
    >
      {`Cache (${groups.groups.length})`}
    </Text>
  );

  const secretPanel = (
    <NavigatorPanel
      id="secrets"
      title="Secrets"
      count={secretRows.length}
      addLabel="Add secret"
      onAdd={() => selectRow("secret", "new")}
      query={secretQuery}
      onQueryChange={setSecretQuery}
      searchPlaceholder="Filter name, account..."
      sort={sortSpec(secretSort, SECRET_SORTS, setSecretSort)}
    >
      <PanelRows
        kind="secrets"
        rows={secretSlots}
        selectedId={selectedKind === "secret" ? selectedId : null}
        onSelect={(id) => selectRow("secret", id)}
        renderRow={renderSecretRow}
        renderHeader={() => null}
        loading={secretsQuery.isPending}
        error={
          secretsQuery.isError
            ? {
                message:
                  secretsQuery.error instanceof Error && secretsQuery.error.message !== ""
                    ? secretsQuery.error.message
                    : "The secret list could not be read.",
                onRetry: () => {
                  void secretsQuery.refetch();
                },
              }
            : null
        }
        empty={
          filterActive(secretQuery) ? (
            <FilterEmpty query={secretQuery} onClear={() => setSecretQuery("")} />
          ) : (
            <PanelEmpty
              title="No secrets yet"
              description="Add a secret to store a provider key; it is never read back."
              onAdd={() => selectRow("secret", "new")}
              addLabel="Add secret"
            />
          )
        }
      />
    </NavigatorPanel>
  );

  const apiPanel = (
    <NavigatorPanel
      id="apis"
      title="APIs"
      count={apiRows.length}
      addLabel="Add provider endpoint"
      onAdd={() => selectRow("api", "new")}
      query={apiQuery}
      onQueryChange={setApiQuery}
      searchPlaceholder="Filter name, protocol, base URL..."
      sort={sortSpec(apiSort, API_SORTS, setApiSort)}
    >
      <PanelRows
        kind="APIs"
        rows={apiSlots}
        selectedId={selectedKind === "api" ? selectedId : null}
        onSelect={(id) => selectRow("api", id)}
        renderRow={renderApiRow}
        renderHeader={() => null}
        loading={apisQuery.isPending}
        error={
          apisQuery.isError
            ? {
                message:
                  apisQuery.error instanceof Error && apisQuery.error.message !== ""
                    ? apisQuery.error.message
                    : "The provider endpoint list could not be read.",
                onRetry: () => {
                  void apisQuery.refetch();
                },
              }
            : null
        }
        empty={
          filterActive(apiQuery) ? (
            <FilterEmpty query={apiQuery} onClear={() => setApiQuery("")} />
          ) : (
            <PanelEmpty
              title="No provider endpoints yet"
              description="An API is a provider account: protocol, endpoint, and auth."
              onAdd={() => selectRow("api", "new")}
              addLabel="Add provider endpoint"
            />
          )
        }
      />
    </NavigatorPanel>
  );

  const typeFilterOptions = [
    { id: "", label: "All types" },
    ...CONNECTION_TYPE_OPTIONS.map((option) => ({
      id: option.value,
      label: option.label,
      count: connections.filter((connection) => connection.type === option.value).length,
    })),
  ];

  const connectionPanel = (
    <NavigatorPanel
      id="connections"
      title="Connections"
      count={connectionRows.length}
      addLabel="Add connection"
      onAdd={() => selectRow("connection", "new")}
      query={connectionQuery}
      onQueryChange={setConnectionQuery}
      searchPlaceholder="Filter name, type, model..."
      filters={{
        label: "Type",
        options: typeFilterOptions,
        activeId: connectionType,
        onChange: setConnectionType,
      }}
      sort={sortSpec(connectionSort, CONNECTION_SORTS, setConnectionSort)}
      headerExtra={cacheToggle}
    >
      {groups.error === null ? null : (
        <div style={{ padding: "var(--ui-space-1) var(--ui-space-2)" }}>
          <ErrorBlock
            title="Cache groups unavailable"
            message={groups.error}
            retry={groups.retry}
            minHeight={0}
          />
        </div>
      )}
      <PanelRows
        kind="connections"
        rows={connected ? cacheSlots : flatConnectionSlots}
        selectedId={selectedKind === "connection" ? selectedId : null}
        onSelect={(id) => selectRow("connection", id)}
        renderRow={renderConnectionRow}
        renderHeader={renderHeader}
        loading={connectionsQuery.isPending}
        error={
          connectionsQuery.isError
            ? {
                message:
                  connectionsQuery.error instanceof Error &&
                  connectionsQuery.error.message !== ""
                    ? connectionsQuery.error.message
                    : "The connection list could not be read.",
                onRetry: () => {
                  void connectionsQuery.refetch();
                },
              }
            : null
        }
        empty={
          filterActive(connectionQuery, connectionType) ? (
            <FilterEmpty
              query={connectionQuery}
              onClear={() => {
                setConnectionQuery("");
                setConnectionType("");
              }}
            />
          ) : (
            <PanelEmpty
              title="No connections yet"
              description="Add a provider endpoint, a secret, and a connection."
              onAdd={() => selectRow("connection", "new")}
              addLabel="Add connection"
            />
          )
        }
      />
    </NavigatorPanel>
  );

  const activePanel =
    section === "secret" ? secretPanel : section === "api" ? apiPanel : connectionPanel;

  return (
    <div
      ref={rootRef}
      data-ui-navigator
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100%",
        minHeight: 0,
        minWidth: 0,
        gap: 6,
        padding: 6,
        overflow: "hidden",
      }}
    >
      {actionError === null ? null : (
        <Alert
          color="red"
          variant="light"
          icon={<IconAlertTriangle size={16} />}
          withCloseButton
          onClose={() => setActionError(null)}
          data-ui-navigator-error
        >
          <Text size="xs">{actionError}</Text>
        </Alert>
      )}

      {compact ? (
        <>
          <Stack gap={2} style={{ flex: "0 0 auto" }} data-ui-section-switch>
            <div data-ui-section-select>
              <Select
                label="Section"
                size="xs"
                data={SECTION_OPTIONS.map((option) => ({ ...option }))}
                value={section}
                allowDeselect={false}
                onChange={(next) => {
                  if (next === null) return;
                  // P4A path 14: the section switch is a selection switch, so a
                  // dirty detail asks Save / Discard / Stay before it moves.
                  void requestSwitch(surfaceId, selection ?? "", () =>
                    setSection(next as PanelKind),
                  );
                }}
              />
            </div>
          </Stack>
          <div style={{ display: "flex", flex: "1 1 auto", minHeight: 0 }}>{activePanel}</div>
        </>
      ) : (
        <>
          <div
            data-ui-panel-row="top"
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))",
              gap: 6,
              flex: "0 0 40%",
              minHeight: 0,
            }}
          >
            {secretPanel}
            {apiPanel}
          </div>
          <div
            data-ui-panel-row="connections"
            style={{ display: "flex", flex: "1 1 auto", minHeight: 0 }}
          >
            {connectionPanel}
          </div>
        </>
      )}
    </div>
  );
}

function FilterEmpty({ query, onClear }: { query: string; onClear(): void }): ReactElement {
  return (
    <PanelEmpty
      title={query.trim() === "" ? "No matches" : `No matches for "${query.trim()}".`}
      description="Adjust the search or the filter."
      onAdd={onClear}
      addLabel="Clear filters"
    />
  );
}


