import type { PcLink, PcLinks } from "../../../shared/pc-links.ts";

export const PC_LINKS_PREFIX = "ovis:pc-links:";
const WEEK = 7 * 86_400_000;
const object = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object";
const date = (x: unknown): x is string => typeof x === "string" && Number.isFinite(Date.parse(x));
const named = (x: unknown, names: readonly string[]): boolean => typeof x === "string" && names.includes(x);
const only = (x: Record<string, unknown>, fields: readonly string[]): boolean => Object.keys(x).every(k => fields.includes(k));

function link(x: unknown): x is PcLink {
  return object(x) && only(x, ["id", "name", "kind", "state", "server_id", "failing_ms", "error_kind"]) &&
    typeof x.id === "string" && typeof x.name === "string" && named(x.kind, ["ssh", "address"]) &&
    named(x.state, ["connected", "disconnected", "connecting", "reconnecting", "error"]) &&
    (x.server_id === undefined || typeof x.server_id === "string") &&
    (x.failing_ms === undefined || typeof x.failing_ms === "number" && Number.isFinite(x.failing_ms) && x.failing_ms >= 0) &&
    (x.error_kind === undefined || named(x.error_kind, ["refused", "unreachable", "timeout", "unknown-host", "auth"]));
}

/** Both sources cross a boundary. Never persist unexpected fields from a peer as part of its map. */
export function pcLinksAnswer(x: unknown): x is PcLinks {
  return object(x) && only(x, ["v", "checked_at", "links", "browsers", "devices"]) && x.v === 1 && date(x.checked_at) &&
    Array.isArray(x.links) && x.links.every(link) &&
    Array.isArray(x.browsers) && x.browsers.every((b: unknown) => object(b) && only(b, ["id", "label", "connected", "last_seen_at"]) &&
      typeof b.id === "string" && typeof b.label === "string" && typeof b.connected === "boolean" && (b.last_seen_at === null || date(b.last_seen_at))) &&
    Array.isArray(x.devices) && x.devices.every((d: unknown) => object(d) && only(d, ["account_device_key", "connected", "route"]) &&
      typeof d.account_device_key === "string" && /^[a-f0-9]{64}$/.test(d.account_device_key) &&
      typeof d.connected === "boolean" && (d.route === undefined || named(d.route, ["relay", "lan", "tailscale"])));
}

export function keepPcLinks(id: string, answer: PcLinks | null): void {
  try {
    if (answer) window.localStorage.setItem(PC_LINKS_PREFIX + id, JSON.stringify(answer));
    else window.localStorage.removeItem(PC_LINKS_PREFIX + id);
  } catch { /* storage can be unavailable; the open page still has its live answer */ }
}

export function keptPcLinks(id: string, now: number): PcLinks | null {
  try {
    const stored = window.localStorage.getItem(PC_LINKS_PREFIX + id);
    if (!stored) return null;
    const x: unknown = JSON.parse(stored);
    if (pcLinksAnswer(x)) {
      const age = now - Date.parse(x.checked_at);
      if (age >= -60_000 && age < WEEK) return x;
    }
  } catch { /* no readable v1 answer */ }
  return null;
}

/** Drop aged answers even for PCs which have disappeared from the directory. */
export function prunePcLinks(now: number): void {
  try {
    const storage = window.localStorage;
    for (let i = storage.length - 1; i >= 0; i--) {
      const key = storage.key(i);
      if (key?.startsWith(PC_LINKS_PREFIX) && !keptPcLinks(key.slice(PC_LINKS_PREFIX.length), now)) storage.removeItem(key);
    }
  } catch { /* storage can be unavailable */ }
}
