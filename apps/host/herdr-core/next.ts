import { core } from "../../../next/server/core.ts";
import { herdr } from "../../../next/server/herdr.ts";
import { Files } from "../../../next/server/files.ts";
import { createNext, type Next } from "../../../next/server/index.ts";
import { herdrSocketPath } from "../herdr/client.ts";
import { dialAddress } from "../herdr/runtime-select.ts";
import { stateDirNames } from "../platform/update-state.ts";
import { coreSocketPath, hcMachine, runtime } from "./runtime.ts";

/** The new Ovis (next/) on the runtime this server runs on. None on a machine reached over SSH, whose core is not on this PC. `hidden`: accounts whose keys stay unread. */
export const nextOvis = (stateDir: string, hidden: () => ReadonlySet<string> | null): Next | null =>
  hcMachine() !== null ? null : createNext(runtime() === "herdr-core" ? core(coreSocketPath()) : herdr(dialAddress(herdrSocketPath())), stateDir, hidden, undefined, undefined, undefined,
    // an install may have a second folder, under the name before this one
    new Files([stateDir, ...Object.values(stateDirNames(process.env))]));
