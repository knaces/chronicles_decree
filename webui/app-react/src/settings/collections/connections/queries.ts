// Server reads and the one change signal of the connections collection
// (ui-collections-guided.md 6.2, 11.2). Every read is a TanStack Query keyed
// under one namespace, so a write invalidates exactly the lists it can change:
//
//   ["connections","secrets"]          GET /secrets
//   ["connections","apis"]             GET /apis
//   ["connections","rows"]             GET /connections
//   ["connections","cache-groups",N]   GET /connections/cache-groups
//   ["user"]                           GET /user (profile defaults)
//   ["profile","effective"]            GET /profile/effective (shipped layers)
//   ["providers"]                      GET /providers (server protocol labels)
//
// Channels write outside React, so they raise `notifyCreated` instead of holding
// a query client. The surface subscribes, invalidates the namespace, and selects
// the server result; the selection is scheduled on a macrotask so the draft has
// already adopted its echo before the channel that produced it is replaced.

import { useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { listAPIs, listConnections, listSecrets } from "../../../api/entities";
import type { API, Connection, SecretInfo } from "../../../api/entities";
import { apiJSON } from "../../../api/http";
import { readProfile } from "../../channels/profile-config";
import type { ProfileResponse } from "../../channels/profile-config";
import type { EffectiveDefaults } from "./connection-payload";

/** One server protocol preset; mirrors the Lit `ProviderSpec` wire shape. */
export interface ProviderSpec {
  key: string;
  label: string;
  connection_types: string[];
  endpoint_modes: string[];
  default_local_port?: number;
  default_base_url?: string;
  default_chat_path?: string;
  default_models_path?: string;
  default_image_path?: string;
  note?: string;
  docs_url?: string;
  supports_stream: boolean;
  supports_models: boolean;
}

/** The one list key namespace; the surface invalidates the whole prefix. */
export const CONNECTION_KEYS = {
  root: ["connections"] as const,
  secrets: ["connections", "secrets"] as const,
  apis: ["connections", "apis"] as const,
  rows: ["connections", "rows"] as const,
  cacheGroups: (revision: number) => ["connections", "cache-groups", revision] as const,
  profile: ["user"] as const,
  effective: ["profile", "effective"] as const,
  providers: ["providers"] as const,
};

export interface CreatedEvent {
  kind: "secret" | "api" | "connection";
  /** The selection key of the entity the server returned. */
  key: string;
  /** True only when this write created the row (an edit never re-selects). */
  created: boolean;
}

let revision = 0;
let lastCreated: CreatedEvent | null = null;
const listeners = new Set<() => void>();

/** Broadcasts that a connection/API/secret write changed the lists. */
export function connectionsChanged(): void {
  revision += 1;
  for (const listener of [...listeners]) listener();
}

/** Records the server result of a create/edit and broadcasts the change. */
export function notifyCreated(event: CreatedEvent): void {
  lastCreated = event;
  connectionsChanged();
}

/** Consumes the pending create/edit event exactly once. */
export function takeCreated(): CreatedEvent | null {
  const event = lastCreated;
  lastCreated = null;
  return event;
}

/** The current signal version; a store read for `useSyncExternalStore`. */
export function connectionsRevision(): number {
  return revision;
}

export function subscribeConnections(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The change version, subscribed; the surface invalidates on each bump. */
export function useConnectionsRevision(): number {
  return useSyncExternalStore(subscribeConnections, connectionsRevision);
}

export function useSecretList() {
  return useQuery<SecretInfo[]>({
    queryKey: CONNECTION_KEYS.secrets,
    queryFn: listSecrets,
  });
}

export function useApiList() {
  return useQuery<API[]>({
    queryKey: CONNECTION_KEYS.apis,
    queryFn: listAPIs,
  });
}

export function useConnectionList() {
  return useQuery<Connection[]>({
    queryKey: CONNECTION_KEYS.rows,
    queryFn: listConnections,
  });
}

/** The five profile connection defaults, read from the profile row. */
export function useUserProfile() {
  return useQuery<ProfileResponse>({
    queryKey: CONNECTION_KEYS.profile,
    queryFn: readProfile,
  });
}

/** Shipped connection/image layers from `/profile/effective` (tolerant read). */
export function useEffectiveDefaults() {
  return useQuery<EffectiveDefaults>({
    queryKey: CONNECTION_KEYS.effective,
    queryFn: async (): Promise<EffectiveDefaults> => {
      const body = await apiJSON<{
        connection_scroll?: EffectiveDefaults["shippedScroll"];
        defaults?: { image?: EffectiveDefaults["imageDefaults"] };
      }>("/profile/effective");
      return {
        ...(body.connection_scroll === undefined
          ? {}
          : { shippedScroll: body.connection_scroll }),
        ...(body.defaults?.image === undefined ? {} : { imageDefaults: body.defaults.image }),
      };
    },
  });
}

/** Server protocol presets: the only owner of protocol keys and labels. */
export function useProviderSpecs() {
  return useQuery<ProviderSpec[]>({
    queryKey: CONNECTION_KEYS.providers,
    queryFn: () => apiJSON<{ providers: ProviderSpec[] }>("/providers").then((body) => body.providers),
    staleTime: 5 * 60_000,
  });
}
