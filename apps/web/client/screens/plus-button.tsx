import { Plus } from "lucide-react";
import type { ReactNode } from "react";
import type { PcView } from "../pc.ts";
import { canBegin, isOn } from "../pcs.ts";
import { use } from "../used.ts";
import { HOME } from "../way.ts";
import { t } from "../words.ts";
import type { NewSpace } from "./plus.tsx";
import { useWanted } from "./together.ts";

export interface PlusProps { all: readonly PcView[]; /** Those the list shows. */ pcs: readonly PcView[]; newSpace: NewSpace; look: string }
/** The "+" itself: it begins on the PC one looks at, where one may begin. Where workspaces of one name stand together nothing says on which, and it leads to the form for new work, where that is chosen with the directory and the agent. */
export function PlusButton({ on, all, pcs, newSpace, look }: PlusProps & { on: PcView }): ReactNode {
  const wanted = useWanted(pcs), begins = (pc: PcView): boolean => isOn(pc) && canBegin(all, pc), said = { "aria-label": t.newSpace, title: t.newSpace }, sign = <Plus size={16} />;
  if (!wanted) return begins(on) && <button type="button" {...use("list_new")} className={`${look} text-dim disabled:opacity-50`} disabled={newSpace.busy(on)} onClick={() => newSpace.start(on)} {...said}>{sign}</button>;
  const places = pcs.filter(begins), first = places.includes(on) ? on : places[0];
  return first && <a {...use("list_new")} className={`${look} text-dim`} href={`${HOME}${first.address}/new`} {...said}>{sign}</a>;
}
