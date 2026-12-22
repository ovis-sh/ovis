/**
 * Whether this version's server would refuse this PC's herdr-core as too old, asked without starting a server or a
 * core. An update asks while the version before still serves (scripts/typecheck.ts): the reason then reaches the app
 * through an updater of any version, and nobody's server is stopped for a start that must fail.
 */
import { HcConnection, HcError } from "../../../packages/hc/connection.ts";
import { connectCoreSocket } from "../../../packages/hc/socket-transport.ts";
import { HC_UPDATE_FIRST, HC_UPDATE_REQUIRED, supportedHcVersion } from "../../../packages/protocol/hc-version.ts";
import { SERVER_DOC } from "./core-lock.ts";
import { type FoundHc, findHc } from "./discovery.ts";
import { coreSocketPath, hcMachine } from "./runtime.ts";
import { chooseRuntime } from "./runtime-choice.ts";

const ANSWER_MS = 2_000;

export interface CoreCheck {
  stateDir: string;
  port: number;
  find?: () => Promise<FoundHc | null>;
  /** the running core's socket */
  socket?: string;
}

/** HC_UPDATE_FIRST, or null: also where the runtime cannot be told, which is the server's own start to say. */
export async function coreTooOld({ stateDir, port, find = findHc, socket }: CoreCheck): Promise<string | null> {
  if (hcMachine() !== null) return null; // another machine's core is looked at once it is connected
  // OVIS_FIRST_RUNTIME left out: chooseRuntime saves it, which only a start may
  const { OVIS_FIRST_RUNTIME: _, ...env } = process.env;
  try {
    if ((await chooseRuntime({ stateDir, port, env })).runtime !== "herdr-core") return null;
    const installed = await find();
    const outdated = installed !== null && !supportedHcVersion(installed.version) || await runningOutdated(socket ?? coreSocketPath());
    return outdated ? HC_UPDATE_FIRST : null;
  } catch (error) {
    console.warn(`herdr-core was not checked before the update: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

/** Whether a core listens at `socket` and its hello names a version too old: no hc command is run, since all but `--version` start a core. */
async function runningOutdated(socket: string): Promise<boolean> {
  let hc: HcConnection | null = null;
  try {
    const transport = await connectCoreSocket(socket);
    hc = new HcConnection(() => transport);
    await hc.call("doc.get", { name: SERVER_DOC }, ANSWER_MS);
    return false;
  } catch (error) {
    return error instanceof HcError && error.kind === "bad_hello" && error.message === HC_UPDATE_REQUIRED;
  } finally {
    hc?.close();
  }
}
