import { afterEach, describe, expect, test } from "bun:test";
import { tempFolders } from "../../../packages/protocol/fs-test-helpers.ts";
import type { PendingMessage } from "../../../packages/protocol/socket-frames.ts";
import type { TelemetryCounts } from "../../../packages/protocol/telemetry.ts";
import { NOTICE_VERSION } from "../../../packages/protocol/telemetry-notice.ts";
import { FEATURE_REQUESTS } from "../../web/src/lib/featureUse.ts";
import { SERVED } from "../routes/served-routes.test-helpers.ts";
import { HOST_USE_ROUTES } from "./telemetry-host-use.ts";
import { Telemetry } from "./telemetry.ts";

const newDir = tempFolders("telemetry-host-");
afterEach(newDir.removeAll);

const DAY_MS = 86_400_000;
const COUNTS_URL = "https://telemetry.test/v1/counts";

function server({ notice = true } = {}) {
  const clock = { now: Date.parse("2026-10-08T12:00:00Z") };
  const sent: TelemetryCounts[] = [];
  const telemetry = new Telemetry({
    stateDir: newDir(), version: "0.5.20", env: {}, platform: "linux", arch: "x64", previousVersion: () => null, countsOn: true,
    activeUrl: "https://telemetry.test/v1/active", countsUrl: COUNTS_URL, now: () => clock.now, noticeGraceMs: 0,
    fetch: (async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url) === COUNTS_URL) sent.push(JSON.parse(String(init?.body)) as TelemetryCounts);
      return new Response(null, { status: 204 });
    }) as typeof fetch,
    setTimer: () => ({ clear: () => {} }),
  });
  const see = () => telemetry.change({ notice_seen: true, notice_version: NOTICE_VERSION });
  if (notice) see();
  const today = () => { telemetry.host.flush(); return telemetry.status().counts?.host; };
  return { telemetry, clock, sent, see, today };
}

const call = (client: string | null, method = "POST", headers: Record<string, string> = {}) =>
  new Request("http://localhost/api/x?pane=secret-pane", { method, headers: { ...(client === null ? {} : { "x-ovis-client": client }), ...headers } });
const message = (id: string, state: PendingMessage["state"], code?: string): PendingMessage =>
  ({ id, request_id: 1, state, text: "secret text", created_at: "2026-10-08T12:00:00Z", ...(code === undefined ? {} : { error: { code, message: code } }) });

describe("what runs without a page, for the anonymous counts", () => {
  test("a program's calls are counted by what they are, a page's own requests and refused calls are not, and no name is kept", () => {
    const { telemetry, today } = server();
    telemetry.host.request(call("ovis-sdk"), "/api/native-tasks/start", 200, false);
    telemetry.host.request(call("secret-program"), "/api/agents", 200, false);
    telemetry.host.request(call("mcp:secret-client"), "/api/agents", 200, false);
    telemetry.host.request(call("mcp:secret-client", "POST", { "x-ovis-tool": "secret_tool" }), "/api/asks/create", 200, false);
    telemetry.host.request(call("ovis-sdk"), "/api/delegations/create", 403, false);
    telemetry.host.request(call(null), "/api/native-tasks/start", 200, false);
    const told = today();
    expect(told).toEqual({ counts: { agent_ask: 1, mcp_call: 1, sdk_call: 1, sdk_program: 1, task_start: 1 }, shown: ["mcp"] });
    expect(JSON.stringify(telemetry.status())).not.toContain("secret");
  });

  test("a queued message is told once as waiting, as stuck when it was, and as how it ended", () => {
    const { telemetry, today } = server();
    telemetry.host.queue([message("a", "queued"), message("b", "queued")]);
    telemetry.host.queue([message("a", "queued"), message("b", "held", "send_failed")]);
    telemetry.host.queue([message("b", "held", "send_failed")], [{ id: "a", outcome: "sent" }]);
    telemetry.host.queue([], [{ id: "a", outcome: "sent" }, { id: "b", outcome: "discarded" }]);
    expect(today()).toEqual({ counts: { queue_sent: 1, queue_stuck: 1, queue_wait: 1, queue_withdrawn: 1 }, shown: [] });
  });

  test("nothing from before the notice or from before an off is kept, even when it was still on its way", () => {
    const { telemetry, see, today } = server({ notice: false });
    telemetry.host.count("sdk_call");
    see();
    expect(today()).toEqual({ counts: {}, shown: [] });
    telemetry.host.count("sdk_call");
    telemetry.change({ enabled: false });
    telemetry.change({ enabled: true });
    expect(today()).toEqual({ counts: {}, shown: [] });
  });

  test("a day with no page open is sent with the next visit", async () => {
    const { telemetry, clock, sent } = server();
    telemetry.host.count("pc_job");
    clock.now += DAY_MS;
    telemetry.host.flush();
    await telemetry.active([]);
    for (let i = 0; i < 100 && sent.length === 0; i++) await Bun.sleep(5);
    expect(sent.map(({ day, narrow, wide, host }) => ({ day, narrow, wide, host }))).toEqual([{ day: "2026-10-08", narrow: null, wide: null, host: { counts: { pc_job: 1 }, shown: [] } }]);
  });

  test("every counted path is one this server answers a POST on", () => {
    const served = (path: string) => Object.entries(SERVED).some(([route, methods]) =>
      route.replace(/:[a-z_]+/g, ":id") === path && methods.split(" ").includes("POST"));
    const counted = [...Object.keys(HOST_USE_ROUTES), ...Object.keys(FEATURE_REQUESTS)].map((path) => path.replace("/api/", ""));
    expect(counted.filter((path) => !served(path))).toEqual([]);
  });
});
