import { core } from "../../../next/server/core.ts";
import { herdr } from "../../../next/server/herdr.ts";
import { createNext, type Host, type Next } from "../../../next/server/index.ts";
import { herdrSocketPath } from "../herdr/client.ts";
import { dialAddress } from "../herdr/runtime-select.ts";
import { coreSocketPath, hcMachine, runtime } from "./runtime.ts";

/** The new Ovis (next/) on the runtime this server runs on. None on a machine reached over SSH, whose core is not on this PC. */
export const nextOvis = (stateDir: string, host: Host): Next | null =>
  hcMachine() !== null ? null : createNext(runtime() === "herdr-core" ? core(coreSocketPath()) : herdr(dialAddress(herdrSocketPath())), stateDir, undefined, undefined, undefined, host);
