import {
  createFapSupport,
  fapSocketPath,
  type CreateFapLinkOptions,
  type FapLink,
  type FapSocketPath,
  type FapSupport,
  type LinkUnavailable,
} from "../../../../../packages/sdk/index.ts";
import type { Transport, WebSocketLike } from "../transport.ts";

export type FapSocketOpener = (path: FapSocketPath) => WebSocketLike;
export type FapProbe = (path?: FapSocketPath) => Promise<number>;

export interface LinkSupportHandle {
  /** A link to the host of this boot (and optional machine), or why there is none; `bootId` is `web_ui.boot_id`. */
  connect(
    bootId: string,
    machineId?: string,
  ): Promise<{ readonly link: FapLink } | { readonly unavailable: LinkUnavailable }>;
  /** Clears cached `not_offered` state for a boot/machine pair, or all cached entries when omitted. */
  reset(bootId?: string, machineId?: string): void;
}

function normalizeMachineKey(machineId?: string): string {
  return machineId === undefined || machineId === "" || machineId === "local" ? "local" : machineId;
}

/**
 * What a host offers, remembered per `(bootId, machineId)`. Delegates to `@ovis/sdk`'s `createFapSupport`.
 * A socket that never opened is told apart by asking the same path without an upgrade (`probe`, through the same
 * transport): a host from before `/ws/fap` answers it with its page (200), while a host that has it answers 401,
 * 403, 426 or 503, and a lost carrier answers nothing. Only the first is remembered, and only while this page's
 * terminal socket to the same host is connected (`terminalConnected`).
 */
export function linkSupport(
  open: FapSocketOpener,
  probe: FapProbe,
  terminalConnected: () => boolean,
  options?: CreateFapLinkOptions,
): LinkSupportHandle {
  const byMachine = new Map<string, FapSupport>();

  const supportFor = (machineId?: string): FapSupport => {
    const effectiveMachineId = machineId ?? options?.machineId;
    const key = normalizeMachineKey(effectiveMachineId);
    const existing = byMachine.get(key);
    if (existing !== undefined) return existing;
    const path = fapSocketPath(key === "local" ? undefined : key);
    const created = createFapSupport(
      open,
      () => probe(path),
      terminalConnected,
      key === "local" ? undefined : { machineId: key },
    );
    byMachine.set(key, created);
    return created;
  };

  return {
    connect(
      bootId: string,
      machineId?: string,
    ): Promise<{ readonly link: FapLink } | { readonly unavailable: LinkUnavailable }> {
      return supportFor(machineId).connect(bootId);
    },
    reset(bootId?: string, machineId?: string): void {
      if (machineId !== undefined || options?.machineId !== undefined) {
        const key = normalizeMachineKey(machineId ?? options?.machineId);
        byMachine.get(key)?.reset(bootId);
        return;
      }
      for (const support of byMachine.values()) support.reset(bootId);
    },
  };
}

/**
 * Builds a `LinkSupportHandle` wired directly to the browser page's `Transport` (native or relay),
 * probing `/ws/fap` (or `/ws/fap?machine_id=<id>`) without leaking socket paths outside `lib/fap/`.
 */
export function transportLinkSupport(
  transport: Transport,
  terminalConnected: () => boolean,
  options?: CreateFapLinkOptions,
): LinkSupportHandle {
  return linkSupport(
    (path) => transport.openSocket(path),
    async (path) => {
      const target = path ?? fapSocketPath(options?.machineId);
      const response = await transport.fetch(target, { method: "GET" });
      return response.status;
    },
    terminalConnected,
    options,
  );
}
