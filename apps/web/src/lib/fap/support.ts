import type { StopSignal } from "../../../../../packages/fap-link/link.ts";
import type { Transport } from "../transport.ts";
import {
  LinkUnavailableError,
  OvisError,
  fapSocketPath,
  socketLink,
  type CreateFapLinkOptions,
  type FapAnySocketPath,
  type FapLink,
  type FapSocketOpener,
  type LinkUnavailable,
} from "./link.ts";

export type { FapSocketOpener };
export type FapProbe = (path?: FapAnySocketPath, signal?: AbortSignal) => Promise<number>;

export interface LinkSupportConnectOptions {
  readonly signal?: AbortSignal | undefined;
  readonly machineId?: string | undefined;
}

export interface LinkSupportHandle {
  /** A link to the host of this boot (and optional machine), or why there is none; `bootId` is `web_ui.boot_id`. */
  connect(
    bootId: string,
    optionsOrMachineId?: string | LinkSupportConnectOptions,
  ): Promise<{ readonly link: FapLink } | { readonly unavailable: LinkUnavailable }>;
  /** Clears cached `not_offered` state for a boot/machine pair, or all cached entries when omitted. */
  reset(bootId?: string, machineId?: string): void;
}

function normalizeMachineKey(machineId?: string): string {
  return machineId === undefined || machineId === "" || machineId === "local" ? "local" : machineId;
}

/**
 * What a host offers, remembered per `(bootId, machineId)`.
 * A socket that never opened is told apart by asking the same path without an upgrade (`probe`, through
 * the same transport): a host from before /ws/fap answers it with its page (200), while a host that has
 * it answers 401, 403, 426 or 503, and a lost carrier answers nothing. Only the first is remembered, and
 * only while this page's terminal socket to the same host is connected (`terminalConnected`), lasting
 * until the host's boot id changes. Aborting `signal` mid-handshake closes the in-progress socket
 * immediately and skips/aborts the compatibility probe without caching `not_offered`.
 */
export function linkSupport(
  open: FapSocketOpener,
  probe: FapProbe,
  terminalConnected: () => boolean,
  options?: CreateFapLinkOptions,
): LinkSupportHandle {
  const notOffered = new Set<string>();

  const whyNotOpened = async (path: FapAnySocketPath, signal?: StopSignal): Promise<LinkUnavailable> => {
    if (signal?.aborted) return { reason: "closed" };
    let onAbort: (() => void) | undefined;
    try {
      const abortSignal = signal instanceof AbortSignal ? signal : undefined;
      const outcome = await (signal === undefined
        ? probe(path)
        : Promise.race<number | "aborted">([
            probe(path, abortSignal),
            new Promise<"aborted">((resolve) => {
              onAbort = () => resolve("aborted");
              signal.addEventListener("abort", onAbort, { once: true });
            }),
          ]));
      if (outcome === "aborted" || signal?.aborted) return { reason: "closed" };
      return outcome === 200 && terminalConnected() ? { reason: "not_offered" } : { reason: "lost" };
    } catch {
      return signal?.aborted ? { reason: "closed" } : { reason: "lost" };
    } finally {
      if (onAbort !== undefined) signal?.removeEventListener("abort", onAbort);
    }
  };

  return {
    async connect(
      bootId: string,
      optionsOrMachineId?: string | LinkSupportConnectOptions,
    ): Promise<{ readonly link: FapLink } | { readonly unavailable: LinkUnavailable }> {
      const connectOptions =
        typeof optionsOrMachineId === "string" ? { machineId: optionsOrMachineId } : optionsOrMachineId;
      const signal = connectOptions?.signal;
      if (signal?.aborted) {
        return { unavailable: { reason: "closed" } };
      }

      const effectiveMachineId = connectOptions?.machineId ?? options?.machineId;
      const machineKey = normalizeMachineKey(effectiveMachineId);
      const cacheKey = `${bootId}\0${machineKey}`;
      if (notOffered.has(cacheKey)) {
        if (terminalConnected()) return { unavailable: { reason: "not_offered" } };
        notOffered.delete(cacheKey);
      }

      const linkOptions: CreateFapLinkOptions | undefined =
        options !== undefined || effectiveMachineId !== undefined
          ? {
              ...options,
              ...(machineKey !== "local" ? { machineId: machineKey } : { machineId: undefined }),
            }
          : undefined;
      const path = fapSocketPath(machineKey === "local" ? undefined : machineKey, options?.mode ?? options?.fapMode);

      const link = socketLink(open, linkOptions);
      try {
        await link.hello(signal);
        if (signal?.aborted) {
          await link.close();
          return { unavailable: { reason: "closed" } };
        }
        return { link };
      } catch (error) {
        if (signal?.aborted) {
          await link.close();
          return { unavailable: { reason: "closed" } };
        }
        if (error instanceof OvisError) {
          await link.close();
          throw error;
        }
        const said: LinkUnavailable = error instanceof LinkUnavailableError ? error.why : { reason: "lost" };
        const why = link.opened() ? said : await whyNotOpened(path, signal);
        if (why.reason === "not_offered" && !signal?.aborted) notOffered.add(cacheKey);
        await link.close();
        return { unavailable: signal?.aborted ? { reason: "closed" } : why };
      }
    },
    reset(bootId?: string, machineId?: string): void {
      if (bootId === undefined && machineId === undefined && options?.machineId === undefined) {
        notOffered.clear();
        return;
      }
      const targetMachine = machineId !== undefined || options?.machineId !== undefined
        ? normalizeMachineKey(machineId ?? options?.machineId)
        : undefined;
      for (const key of [...notOffered]) {
        const sep = key.indexOf("\0");
        const entryBoot = sep >= 0 ? key.slice(0, sep) : key;
        const entryMachine = sep >= 0 ? key.slice(sep + 1) : "local";
        if (bootId !== undefined && entryBoot !== bootId) continue;
        if (targetMachine !== undefined && entryMachine !== targetMachine) continue;
        notOffered.delete(key);
      }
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
    async (path, signal) => {
      const target = path ?? fapSocketPath(options?.machineId);
      const response = await transport.fetch(target, {
        method: "GET",
        ...(signal !== undefined ? { signal } : {}),
      });
      return response.status;
    },
    terminalConnected,
    options,
  );
}
