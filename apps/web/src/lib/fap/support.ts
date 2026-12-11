import type { StopSignal } from "../../../../../packages/fap-link/link.ts";
import type { FapSocketPath } from "../../../../../packages/fap-link/socket.ts";
import {
  createFapSupport,
  type CreateFapLinkOptions,
  type FapLink,
  type FapSupport,
  type LinkUnavailable,
} from "../../../../../packages/sdk/index.ts";
import type { Transport, WebSocketLike } from "../transport.ts";

export type FapSocketOpener = (path: FapSocketPath) => WebSocketLike;
export type FapProbe = (signal?: StopSignal) => Promise<number>;

export interface LinkSupportConnectOptions {
  readonly signal?: StopSignal | undefined;
}

export interface LinkSupportHandle {
  /** A link to the host of this boot, or why there is none; `bootId` is the host's `web_ui.boot_id`. */
  connect(
    bootId: string,
    options?: LinkSupportConnectOptions,
  ): Promise<{ readonly link: FapLink } | { readonly unavailable: LinkUnavailable }>;
  /** Clears cached `not_offered` state for a boot, or all cached entries when omitted. */
  reset(bootId?: string): void;
}

/**
 * What a host offers, remembered per `bootId`. Delegates to `@ovis/sdk`'s `createFapSupport`.
 * A socket that never opened is told apart by asking the same `/ws/fap` path without an upgrade (`probe`, through the
 * same transport): a host from before `/ws/fap` answers it with its page (200), while a host that has it answers 401,
 * 403, 426 or 503, and a lost carrier answers nothing. Only the first is remembered, and only while this page's
 * terminal socket to the same host is connected (`terminalConnected`).
 */
export function linkSupport(
  open: FapSocketOpener,
  probe: FapProbe,
  terminalConnected: () => boolean,
  options?: CreateFapLinkOptions,
): LinkSupportHandle {
  const support: FapSupport = createFapSupport(open, probe, terminalConnected, options);
  return {
    connect(
      bootId: string,
      connectOptions?: LinkSupportConnectOptions,
    ): Promise<{ readonly link: FapLink } | { readonly unavailable: LinkUnavailable }> {
      return support.connect(
        bootId,
        connectOptions?.signal !== undefined ? { signal: connectOptions.signal } : undefined,
      );
    },
    reset(bootId?: string): void {
      support.reset(bootId);
    },
  };
}

/**
 * Builds a `LinkSupportHandle` wired directly to the browser page's `Transport` (native or relay),
 * probing `/ws/fap` without leaking socket paths outside `lib/fap/`.
 */
export function transportLinkSupport(
  transport: Transport,
  terminalConnected: () => boolean,
  options?: CreateFapLinkOptions,
): LinkSupportHandle {
  return linkSupport(
    (path) => transport.openSocket(path),
    async (signal) => {
      const response = await transport.fetch("/ws/fap", {
        method: "GET",
        ...(signal instanceof AbortSignal ? { signal } : {}),
      });
      return response.status;
    },
    terminalConnected,
    options,
  );
}
