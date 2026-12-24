import { core } from "../../../next/server/core.ts";
import { herdr } from "../../../next/server/herdr.ts";
import { Files } from "../../../next/server/files.ts";
import { createNext, type Next } from "../../../next/server/index.ts";
import { herdrSocketPath } from "../herdr/client.ts";
import { dialAddress } from "../herdr/runtime-select.ts";
import { stateDirNames } from "../platform/update-state.ts";
import { coreSocketPath, hcEnv, hcMachine, runtime } from "./runtime.ts";
import { userTerminalEnv } from "./terminal-env.ts";

/** The new Ovis (next/) on the runtime this server runs on. None on a machine reached over SSH, whose core is not on this PC. */
export const nextOvis = (stateDir: string): Next | null =>
  hcMachine() !== null ? null : createNext(runtime() === "herdr-core" ? core(coreSocketPath(), () => userTerminalEnv(hcEnv() ?? process.env)) : herdr(dialAddress(herdrSocketPath())), stateDir, undefined, undefined, undefined,
    // an install may have a second folder, under the name before this one
    new Files([stateDir, ...Object.values(stateDirNames(process.env))]));
