import { join } from "node:path";
import { core } from "../../../next/server/core.ts";
import { herdr } from "../../../next/server/herdr.ts";
import { createNext, type Host, type Next } from "../../../next/server/index.ts";
import { herdrSocketPath } from "../herdr/client.ts";
import { dialAddress } from "../herdr/runtime-select.ts";
import { stateDirNames } from "../platform/update-state.ts";
import { stoppedAs } from "../services/next-stopped.ts";
import { coreSocketPath, hcMachine, openingEnv, runtime } from "./runtime.ts";

/** The new Ovis (next/) on the runtime this server runs on, or on the machine of this PC's core that it stands for (machine-entry.ts). */
export function nextOvis(stateDir: string, given: Omit<Host, "kept">): Next {
  // an install may have a second folder, under the name before this one
  const machine = hcMachine(), host: Host = { ...given, kept: Object.values(stateDirNames(process.env)) };
  // the accounts signed in to here are not that machine's
  if (machine) return createNext(core(coreSocketPath(), undefined, machine), stateDir, { ...host, usage: () => false });
  const own = runtime() === "herdr-core" ? core(coreSocketPath(), openingEnv) : herdr(dialAddress(herdrSocketPath()), undefined, undefined, join(stateDir, "next-moved.json"));
  // today's Ovis knows a pane that went to another workspace by the id herdr gave it there
  const now = (pane: string): string => own.own?.(pane) ?? pane, { counts, stopped } = host;
  return createNext(own, stateDir, { ...host, muted: (pane, pc) => host.muted(pc === undefined ? now(pane) : pane, pc), finish: (pane) => host.finish(now(pane)), typed: (pane) => host.typed(now(pane)), seen: (pane) => host.seen(now(pane)), ...counts && { counts: { ...counts, answering: (pane) => counts.answering(now(pane)) } }, ...stopped && { stopped: stoppedAs(stopped, own) } });
}
