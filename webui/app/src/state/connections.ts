// Connection capability helpers. The API `?type=` filter is an exact
// type match, so capability checks (multimodal counts as both chat and
// image) live here for every picker/guide to share.
import { api } from "../api/client";
import type { Connection } from "../api/types";

export type ConnectionNeed = "chat" | "image";

export function isChatCapable(connection: Connection): boolean {
  return connection.type === "chat" || connection.type === "multimodal";
}

export function isImageCapable(connection: Connection): boolean {
  if (connection.type === "image") return true;
  return connection.type === "multimodal" && connection.config?.multimodal?.image === true;
}

/** Filters a connection list down to the ones that can serve one need. */
export function connectionsFor(connections: Connection[], need: ConnectionNeed): Connection[] {
  return connections.filter(need === "chat" ? isChatCapable : isImageCapable);
}

/** Loads every connection and returns the ones that serve one need. */
export async function loadConnectionsFor(need: ConnectionNeed): Promise<Connection[]> {
  const { connections } = await api.connections.list();
  return connectionsFor(connections, need);
}

/** True when at least one connection can serve the need (best effort). */
export async function hasConnectionsFor(need: ConnectionNeed): Promise<boolean> {
  try {
    return (await loadConnectionsFor(need)).length > 0;
  } catch {
    return false;
  }
}
