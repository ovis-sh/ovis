import { core } from "../../../next/server/core.ts";
import { herdr } from "../../../next/server/herdr.ts";
import { createNext, type Host, type Next } from "../../../next/server/index.ts";
import { herdrSocketPath } from "../herdr/client.ts";
import { dialAddress } from "../herdr/runtime-select.ts";
import { stateDirNames } from "../platform/update-state.ts";
import { coreSocketPath, hcEnv, hcMachine, runtime } from "./runtime.ts";
import { userTerminalEnv } from "./terminal-env.ts";

/** The new Ovis (next/) on the runtime this server runs on, or on the machine of this PC's core that it stands for (machine-entry.ts). */
export function nextOvis(stateDir: string, given: Omit<Host, "kept">): Next {
  // an install may have a second folder, under the name before this one
  const machine = hcMachine(), host: Host = { ...given, kept: Object.values(stateDirNames(process.env)) };
  // the accounts signed in to here are not that machine's
  if (machine) return createNext(core(coreSocketPath(), undefined, machine), stateDir, { ...host, usage: () => false });
  return createNext(runtime() === "herdr-core" ? core(coreSocketPath(), () => userTerminalEnv(hcEnv() ?? process.env)) : herdr(dialAddress(herdrSocketPath())), stateDir, host);
}
