import { expect, it } from "bun:test";
import { ApiError } from "../api.ts";
import { windowCanOffer } from "../relay/pcHub.ts";
import { windowOpenFailed } from "./windowPcTunnels.ts";

// DESIGN 2.3, the guard on 4012, in the desktop window: the server's typed refusal reaches the row as its own reason,
// takes no retry, and no newer answered check offers the PC again; only Check again does
it("reads the server's offer_changed as a final changed security offer, and keeps retrying what it does not know", () => {
  const refused = windowOpenFailed(new ApiError("/api/machines/relay/account/open", 502, "Connection blocked", "offer_changed"));
  expect(refused).toEqual({ reason: "offer-changed", retry: false });
  expect(windowCanOffer({ state: "failed", answered: 1, reason: refused.reason }, { answered: 5, roster: "", reached: true })).toBe(false);
  expect(windowOpenFailed(new ApiError("/api/machines/relay/account/open", 502, "That PC could not be reached.", "machine_unavailable"))).toEqual({ reason: undefined, retry: true });
  expect(windowOpenFailed(new DOMException("deadline", "TimeoutError"))).toEqual({ reason: "pc-unresponsive", retry: true });
});
