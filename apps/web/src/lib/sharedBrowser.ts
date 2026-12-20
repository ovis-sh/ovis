import type { BrowserPanel } from "../../../../packages/protocol/browser-panel.ts";
import { createWebOvisTransport } from "./api-request-id.ts";
import { viewClient } from "./fap/live-views.ts";

export async function readSharedPage(bootId: string, id: string, signal: AbortSignal) {
  const call = viewClient(createWebOvisTransport());
  const { frame } = await call<{ frame: string | null }>({ scope: "browser-tab", bootId, id, action: "preview" }, signal);
  return frame?.startsWith("data:image/jpeg;base64,") ? frame : null;
}

export function placeSharedPage(bootId: string, id: string, paneId: string) {
  return viewClient(createWebOvisTransport())<BrowserPanel>({ scope: "browser-tab", bootId, id, action: "place", paneId });
}
