import { useState } from "react";
import { later } from "./later.ts";
import type { PcView } from "./pc.ts";
import { shownOf, stoppedIn } from "./pcs.ts";

const useStopped = later(() => import("./stopped.tsx"));

/** What a restart ended, to be started again: of all PCs, or of one terminal. It stays for what is to be said once nothing is offered any more. */
export function Restarted({ pcs, pane }: { pcs: readonly PcView[]; pane?: string }) {
  const some = shownOf(pcs).flatMap(stoppedIn).some((one) => pane === undefined || one.pane === pane), [stood, setStood] = useState(some);
  if (some && !stood) setStood(true);
  return stood && <Part pcs={pcs} pane={pane} />;
}

function Part({ pcs, pane }: { pcs: readonly PcView[]; pane: string | undefined }) {
  const part = useStopped();
  return part && (pane === undefined ? <part.StoppedAll pcs={pcs} /> : <part.StoppedHere pc={pcs[0]!} pane={pane} />);
}
