import { badRequest, jsonResponse, readJsonObject, setRequestRoute } from "../platform/http.ts";
import { sameOrigin } from "../services/access/machine-security.ts";
import { coreConnection } from "../herdr-core/runtime.ts";
import { capabilities } from "../runtime/capabilities.ts";
import { SCREEN_WRITE_TTL_MS, type ScreenOutcome, screenWrites, type ScreenWrites } from "../terminal/screen-writes.ts";

export const SCREEN_WRITE_PATH = "/api/screen/write";
export const SCREEN_WRITTEN_PATH = "/api/screen/written";
export const SCREEN_DIRECT_PATH = "/api/screen/direct";
const SCREEN_PATHS: readonly string[] = [SCREEN_WRITE_PATH, SCREEN_WRITTEN_PATH, SCREEN_DIRECT_PATH];

export interface ScreenRouteDeps {
  readonly writes: ScreenWrites;
  /** the id of the core whose terminals this server reaches on its own hc connection, or null where it reaches none (plain herdr) */
  readonly core: () => Promise<string | null>;
}

const servedCore = async (): Promise<string | null> => capabilities().attach === "hc" ? (await coreConnection().hello()).core.id : null;

const OUTCOMES: readonly ScreenOutcome[] = ["handed", "unused", "lost"];
const outcomeOf = (value: unknown): ScreenOutcome | null => OUTCOMES.find((outcome) => outcome === value) ?? null;

const refuse = (code: string, message: string, status: number): Response => jsonResponse({ error: { code, message } }, status, { "cache-control": "no-store" });

/**
 * An Ovis TUI's writes at this PC's write gate (screen-writes.ts): `write` waits until the pane's gate admits the
 * screen's write and answers its ticket, `written` ends it once the screen handed its bytes to its own hc channel, and
 * `direct` says the screen typed without an admission (its answer never came), which leaves the pane unknown. Only
 * this PC's own window may ask (a TUI reaches its PC over loopback), and only for the core this server serves: a pane of
 * another core has another gate.
 */
export async function handleScreenRequest(request: Request, pathname: string, ownWindow: boolean, deps: ScreenRouteDeps = { writes: screenWrites, core: servedCore }): Promise<Response | null> {
  if (!SCREEN_PATHS.includes(pathname)) return null;
  setRequestRoute(pathname);
  if (request.method !== "POST") return refuse("method_not_allowed", "use POST", 405);
  if (!ownWindow || !sameOrigin(request)) return refuse("local_required", "Only a screen on this PC writes through its gate.", 403);
  const body = await readJsonObject<{ terminal?: unknown; core?: unknown; screen?: unknown; ticket?: unknown; outcome?: unknown }>(request);
  if (body instanceof Response) return body;
  if (pathname === SCREEN_WRITTEN_PATH) {
    const { ticket, screen, core } = body;
    const outcome = outcomeOf(body.outcome);
    if (typeof ticket !== "string" || typeof screen !== "string" || typeof core !== "string" || outcome === null) {
      return badRequest("invalid_params", "ticket, screen, core and outcome (handed, unused or lost) are required");
    }
    return await deps.writes.written(ticket, screen, core, outcome) ? jsonResponse({ ok: true }, 200, { "cache-control": "no-store" }) : refuse("ticket_not_open", "No write of that ticket is open.", 404);
  }
  const { terminal, core, screen } = body;
  if (typeof terminal !== "string" || !terminal || typeof core !== "string" || !core || typeof screen !== "string" || !screen) {
    return badRequest("invalid_params", "terminal, core and screen are required");
  }
  if (await deps.core() !== core) return refuse("core_not_served", "This server does not serve that core.", 409);
  if (pathname === SCREEN_DIRECT_PATH) {
    deps.writes.direct(terminal);
    return jsonResponse({ ok: true }, 200, { "cache-control": "no-store" });
  }
  return jsonResponse({ ticket: await deps.writes.admit(terminal, screen, core), ttl_ms: SCREEN_WRITE_TTL_MS }, 200, { "cache-control": "no-store" });
}
