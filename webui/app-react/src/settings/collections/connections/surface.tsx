// The connections collection surface (ui-collections-guided.md 6.1, 6.2, 7.2).
//
// One `CollectionWorkspace`: the composite navigator on the left, one detail
// editor for the selected entity on the right, and the host's action region as
// the detail footer. Selection is local to the host; this module maps it to the
// one channel of that entity:
//
//   secret:<name>    PUT /secrets/{name}      token "" (write-only)
//   api:<id>         PATCH /apis/{id}         row updated_at token
//   connection:<id>  PATCH /connections/{id}  row updated_at token
//   *:new            POST/PUT create          token ""
//
// Every user selection goes through P4A's switch guard (`requestSwitch`, plan
// 4.7 path 14); a create that succeeds selects the server's row (the change
// signal carries the id). No selection has no draft, so its footer is the Add
// primary instead of an action region: the P4A footer cannot express "no Save"
// while `mode: "draft"`.

import { useCallback, useEffect, useState } from "react";
import type { ReactElement, ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Group, Text } from "@mantine/core";
import { IconAlertTriangle, IconPlugConnected } from "@tabler/icons-react";
import type { API, Connection } from "../../../api/entities";
import type { DraftChannel, DraftController } from "../../../editor/draft-controller";
import { requestSwitch } from "../../../editor/leave-guard";
import { CollectionDetail } from "../../../collections/collection-detail";
import { CollectionWorkspace } from "../../../collections/collection-workspace";
import type { CollectionSelection } from "../../../collections/selection";
import { ActionRegion } from "../../../editor/action-region";
import type { ActionRegionDestructive } from "../../../editor/action-region";
import { EmptyStateBlock, ErrorBlock } from "../../../panels/state-blocks";
import { collectionTitles } from "../collection-tabs";
import type { CollectionSurfaceDef, CollectionSurfaceProps } from "../surface";
import {
  connectionChannel,
  apiChannel,
  secretChannel,
} from "./connection-payload";
import { isCreateKey, selectionId, selectionKind, typeLabel } from "./rows";
import type { PanelKind } from "./rows";
import {
  CONNECTION_KEYS,
  takeCreated,
  useApiList,
  useConnectionList,
  useConnectionsRevision,
  useEffectiveDefaults,
  useProviderSpecs,
  useSecretList,
  useUserProfile,
} from "./queries";
import { NEW_SELECTION } from "./rows";
import {
  commandCopyConnection,
  commandDeleteApi,
  commandDeleteConnection,
  commandDeleteSecret,
  ConnectionsNavigator,
} from "./navigator";
import { PROFILE_DEFAULT_LABELS, PROFILE_DEFAULT_ROLE_ORDER, profileConnectionDefaults } from "./defaults-popover";
import { SecretEditor } from "./editor-secret";
import { ApiEditor } from "./editor-api";
import { ConnectionEditor } from "./editor-connection";

const TITLE = collectionTitles().connections;

/** The one channel of the selected entity; `[]` for no selection. */
export function channelsForSelection(selection: CollectionSelection): DraftChannel<unknown>[] {
  if (selection === null) return [];
  const kind = selectionKind(selection);
  if (kind === null) return [];
  const id = selection;
  const create = isCreateKey(selection);
  const entityId = create ? null : selectionId(selection);
  if (kind === "secret") return [secretChannel(id, entityId)];
  if (kind === "api") return [apiChannel(id, entityId === null ? null : Number(entityId))];
  return [connectionChannel(id, entityId === null ? null : Number(entityId))];
}

export const surface: CollectionSurfaceDef = {
  id: "connections",
  title: TITLE,
  channels: (_ctx, selection) => channelsForSelection(selection),
  render(props) {
    return <ConnectionsWorkspace {...props} />;
  },
};

type AddKind = PanelKind;

function ConnectionsWorkspace({
  ctx,
  draft,
  actions,
  selection,
  onSelect,
}: CollectionSurfaceProps): ReactElement {
  const queryClient = useQueryClient();
  const revision = useConnectionsRevision();
  const secretsQuery = useSecretList();
  const apisQuery = useApiList();
  const connectionsQuery = useConnectionList();
  const profileQuery = useUserProfile();
  const effective = useEffectiveDefaults();
  const providersQuery = useProviderSpecs();
  const [detailError, setDetailError] = useState<string | null>(null);

  // One subscription: refetch the lists after any write, and select the row the
  // server returned for a create. The selection waits one macrotask so the
  // create channel has already adopted its echo (a switch first would strand it).
  useEffect(() => {
    if (revision === 0) return;
    void queryClient.invalidateQueries({ queryKey: CONNECTION_KEYS.root });
    void queryClient.invalidateQueries({ queryKey: CONNECTION_KEYS.profile });
    const created = takeCreated();
    if (created === null || !created.created) return;
    const timer = setTimeout(() => onSelect(created.key), 0);
    return () => clearTimeout(timer);
  }, [revision, queryClient, onSelect]);

  const selectGuarded = useCallback(
    (key: string | null) => {
      // A null target clears the selection; both directions ask the same guard.
      const next = key ?? "";
      void requestSwitch(ctx.surfaceId, next, () => (key === null ? onSelect(null) : onSelect(next)));
    },
    [ctx.surfaceId, onSelect],
  );

  const back = useCallback((): false => {
    void requestSwitch(ctx.surfaceId, selection ?? "", () => onSelect(null));
    // The guard answers asynchronously; keep the detail open until it does.
    return false;
  }, [ctx.surfaceId, selection, onSelect]);

  const selectNew = useCallback(
    (kind: AddKind) => {
      selectGuarded(NEW_SELECTION[kind]);
    },
    [selectGuarded],
  );

  const kind = selectionKind(selection);
  const create = selection !== null && isCreateKey(selection);
  const entityId =
    selection === null || kind === null || create ? null : selectionId(selection);

  const secrets = secretsQuery.data ?? [];
  const apis = apisQuery.data ?? [];
  const connections = connectionsQuery.data ?? [];
  const profileDefaults = profileConnectionDefaults(profileQuery.data?.config);

  const selectedSecret = kind === "secret" && entityId !== null
    ? secrets.find((secret) => secret.name === entityId)
    : undefined;
  const secretInUse = selectedSecret !== undefined
    ? apis.some((api) => api.config?.secret_name === selectedSecret.name)
    : false;
  const selectedApi: API | undefined =
    kind === "api" && entityId !== null
      ? apis.find((api) => api.id === Number(entityId))
      : undefined;
  const selectedConnection: Connection | undefined =
    kind === "connection" && entityId !== null
      ? connections.find((connection) => connection.id === Number(entityId))
      : undefined;

  const detail = renderDetail({
    draft,
    selection,
    kind,
    create,
    entityId,
    secrets,
    apis,
    connections,
    providers: providersQuery.data ?? [],
    imageDefaults: effective.data?.imageDefaults ?? {},
    selectedSecret,
    selectedApi,
    selectedConnection,
    secretInUse,
    profileDefaults,
    detailError,
    onAdd: selectNew,
    setDetailError,
    actions,
  });

  return (
    <CollectionWorkspace
      list={
        <ConnectionsNavigator
          surfaceId={ctx.surfaceId}
          selection={selection}
          onSelect={selectGuarded}
        />
      }
      detail={detail}
      selection={selection}
      onBack={back}
    />
  );
}

interface DetailOptions {
  draft: DraftController;
  selection: CollectionSelection;
  kind: PanelKind | null;
  create: boolean;
  entityId: string | null;
  secrets: ReturnType<typeof useSecretList>["data"];
  apis: readonly API[];
  connections: readonly Connection[];
  providers: NonNullable<ReturnType<typeof useProviderSpecs>["data"]>;
  imageDefaults: Parameters<typeof ConnectionEditor>[0]["imageDefaults"];
  selectedSecret: { name: string; account: string } | undefined;
  selectedApi: API | undefined;
  selectedConnection: Connection | undefined;
  secretInUse: boolean;
  profileDefaults: ReturnType<typeof profileConnectionDefaults>;
  detailError: string | null;
  onAdd(kind: AddKind): void;
  setDetailError(message: string | null): void;
  actions: CollectionSurfaceProps["actions"];
}

function renderDetail(options: DetailOptions): ReactElement {
  const {
    draft,
    selection,
    kind,
    create,
    entityId,
    secrets,
    apis,
    providers,
    imageDefaults,
    selectedSecret,
    selectedApi,
    selectedConnection,
    secretInUse,
    profileDefaults,
    detailError,
    onAdd,
    setDetailError,
    actions,
  } = options;

  if (selection === null || kind === null) {
    return (
      <CollectionDetail
        title={TITLE}
        compact={false}
        selectionKey={null}
        footer={<AddFooter onAdd={onAdd} />}
      >
        <EmptyStateBlock
          icon={<IconPlugConnected size={28} />}
          title="Connections"
          description="Select an item on the left, or create one with a + button."
          action={
            <Group gap="xs">
              <Button size="compact-sm" variant="default" onClick={() => onAdd("secret")}>
                Add secret
              </Button>
              <Button size="compact-sm" variant="default" onClick={() => onAdd("api")}>
                Add provider endpoint
              </Button>
            </Group>
          }
        />
      </CollectionDetail>
    );
  }

  const channelId = selection;
  const loadError = draft.loadError?.channelId === channelId ? draft.loadError : null;
  const body = loadError === null ? null : (
    <ErrorBlock
      title="This item could not be loaded"
      message={loadError.message}
      retry={() => {
        void draft.reload(channelId);
      }}
    />
  );

  let secondary: ReactNode = undefined;
  let destructive: ActionRegionDestructive | undefined;
  let title = "New";
  let badges: string[] = [];
  let editor: ReactNode = body;

  if (kind === "secret") {
    title = create
      ? "New secret"
      : selectedSecret === undefined
        ? `Secret: ${entityId ?? ""}`
        : `Secret: ${selectedSecret.name}`;
    destructive =
      create || entityId === null
        ? undefined
        : {
            label: "Delete",
            onClick: () => commandDeleteSecret(entityId, setDetailError),
          };
    if (body === null) {
      editor = (
        <SecretEditor
          key={channelId}
          draft={draft}
          channel={channelId}
          name={create ? null : (selectedSecret?.name ?? entityId)}
          inUse={secretInUse}
        />
      );
    }
  } else if (kind === "api") {
    title = create
      ? "New provider endpoint"
      : selectedApi === undefined
        ? `Provider endpoint: #${entityId ?? ""}`
        : `Provider endpoint: ${selectedApi.name || selectedApi.protocol} #${selectedApi.id}`;
    badges = selectedApi === undefined ? [] : [selectedApi.protocol];
    destructive =
      create || selectedApi === undefined
        ? undefined
        : {
            label: "Delete",
            onClick: () => commandDeleteApi(selectedApi, setDetailError),
          };
    if (body === null) {
      editor = (
        <ApiEditor
          key={channelId}
          draft={draft}
          channel={channelId}
          secrets={secrets ?? []}
          providers={providers}
        />
      );
    }
  } else {
    title = create
      ? "New connection"
      : selectedConnection === undefined
        ? `Connection: #${entityId ?? ""}`
        : `Connection: ${selectedConnection.name} #${selectedConnection.id}`;
    if (create) {
      badges = [];
    } else if (selectedConnection !== undefined) {
      badges = [typeLabel(selectedConnection.type)];
      if (
        PROFILE_DEFAULT_ROLE_ORDER.some(
          (role) => profileDefaults[role] === selectedConnection.id,
        )
      ) {
        badges.push(
          `default: ${PROFILE_DEFAULT_ROLE_ORDER.filter(
            (role) => profileDefaults[role] === selectedConnection.id,
          )
            .map((role) => PROFILE_DEFAULT_LABELS[role])
            .join(", ")}`,
        );
      }
    }
    if (create || selectedConnection === undefined) {
      secondary = undefined;
      destructive = undefined;
    } else {
      const connection = selectedConnection;
      secondary = (
        <Group gap="xs" wrap="nowrap">
          <Button
            size="compact-sm"
            variant="subtle"
            onClick={() => commandCopyConnection(connection, setDetailError)}
            data-ui-secondary-command="copy"
          >
            Copy
          </Button>
        </Group>
      );
      destructive = {
        label: "Delete",
        onClick: () => commandDeleteConnection(connection, setDetailError),
      };
    }
    if (body === null) {
      editor = (
        <ConnectionEditor
          key={channelId}
          draft={draft}
          channel={channelId}
          connectionId={create ? null : (selectedConnection?.id ?? null)}
          apis={apis}
          providers={providers}
          imageDefaults={imageDefaults}
        />
      );
    }
  }

  const footerProps = {
    ...actions,
    ...(secondary === undefined ? {} : { secondary }),
    ...(destructive === undefined ? {} : { destructive }),
  };

  return (
    <CollectionDetail
      title={title}
      badges={badges}
      compact={false}
      selectionKey={selection}
      footer={<ActionRegion {...footerProps} />}
    >
      {detailError === null ? null : (
        <Alert
          color="red"
          variant="light"
          icon={<IconAlertTriangle size={16} />}
          withCloseButton
          onClose={() => setDetailError(null)}
          data-ui-detail-error
          mb="sm"
        >
          <Text size="sm">{detailError}</Text>
        </Alert>
      )}
      {editor}
    </CollectionDetail>
  );
}

function AddFooter({ onAdd }: { onAdd(kind: AddKind): void }): ReactElement {
  return (
    <Group gap="sm" justify="space-between" wrap="nowrap" style={{ padding: "6px var(--ui-space-3)" }}>
      <Text size="xs" c="dimmed">
        No item selected.
      </Text>
      <Group gap="xs" wrap="nowrap">
        <Button size="compact-sm" variant="default" onClick={() => onAdd("secret")}>
          Add secret
        </Button>
        <Button size="compact-sm" variant="default" onClick={() => onAdd("api")}>
          Add provider endpoint
        </Button>
        <Button size="compact-sm" onClick={() => onAdd("connection")} data-ui-add-primary>
          Add connection
        </Button>
      </Group>
    </Group>
  );
}

