import type { SocketData } from "./connections.ts";

/**
 * What a connection is, beyond its grant: the host's own (a delegated task's send, delegation-send.ts), which is no page
 * and counts no visit, or an agent's or a script's SDK socket (packages/protocol/delegation.ts SDK_CLIENT_HEADER).
 * Keyed by the connection's data object, as connections.ts keys its state.
 */
const hosts = new WeakSet<SocketData>();
const sdks = new WeakSet<SocketData>();

export function markHostConnection(data: SocketData): SocketData { hosts.add(data); return data; }
export function markSdkConnection(data: SocketData): SocketData { sdks.add(data); return data; }
export const hostConnection = (data: SocketData): boolean => hosts.has(data);
export const sdkConnection = (data: SocketData): boolean => sdks.has(data);
