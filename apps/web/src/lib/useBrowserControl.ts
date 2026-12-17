/**
 * An agent's control of the browser panel this window shows (packages/protocol/browser-control.ts), read from the
 * server for as long as the panel is shown: each read waits on the server until the control or its page changes, so
 * a panel nobody drives costs one waiting request. The person's input goes to the page through the server, which
 * gives the page to the person before it sends anything on.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { ApiError } from "@ovis/sdk/host";
import type { ControlState, PersonInput } from "../../../../packages/protocol/browser-control.ts";
import { host } from "./host.ts";

type Requests = Pick<typeof host.browser, "controlState" | "input" | "handBack">;

const RETRY_MS = 3_000;

export interface BrowserControlView {
  state: ControlState | null;
  input: (input: PersonInput) => void;
  handBack: () => void;
}

export function useBrowserControl(panelId: string | null, requests: Requests = host.browser): BrowserControlView {
  const [read, setRead] = useState<{ panelId: string; state: ControlState } | null>(null);
  const scrolling = useRef<{ dx: number; dy: number; sending: boolean }>({ dx: 0, dy: 0, sending: false });

  useEffect(() => {
    if (panelId === null) return;
    const stop = new AbortController();
    let retry: ReturnType<typeof setTimeout> | undefined;
    const next = (after?: number): void => {
      requests.controlState(panelId, after, stop.signal).then((state) => {
        if (stop.signal.aborted) return;
        setRead({ panelId, state });
        next(state.seq);
      }, (error: unknown) => {
        // a closed panel has no control to read; the panel itself leaves through the panel store
        if (stop.signal.aborted || (error instanceof ApiError && error.code === "browser_panel_closed")) return;
        retry = setTimeout(() => next(after), RETRY_MS);
      });
    };
    next();
    return () => { stop.abort(); clearTimeout(retry); };
  }, [panelId, requests]);

  const input = useCallback((given: PersonInput): void => {
    if (panelId === null) return;
    if (given.kind !== "scroll") {
      void requests.input(panelId, given).catch(() => undefined);
      return;
    }
    // a wheel sends many small steps: they are added up while one is on its way
    const wheel = scrolling.current;
    wheel.dx += given.dx;
    wheel.dy += given.dy;
    if (wheel.sending) return;
    const send = (): void => {
      const { dx, dy } = wheel;
      wheel.dx = 0;
      wheel.dy = 0;
      wheel.sending = true;
      void requests.input(panelId, { kind: "scroll", dx, dy }).catch(() => undefined).finally(() => {
        wheel.sending = false;
        if (wheel.dx !== 0 || wheel.dy !== 0) send();
      });
    };
    send();
  }, [panelId, requests]);

  const handBack = useCallback((): void => {
    if (panelId !== null) void requests.handBack(panelId).catch(() => undefined);
  }, [panelId, requests]);

  return { state: read !== null && read.panelId === panelId ? read.state : null, input, handBack };
}
