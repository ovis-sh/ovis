import { ChevronDown, LoaderCircle, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Pane, Runs } from "../protocol/v1.ts";
import type { ChatReader } from "./chat/reader.ts";
import { later } from "./later.ts";
import { act, stops, uuid } from "./outbox.ts";
import { Mark } from "./parts.tsx";
import { shows } from "./used.ts";
import { t } from "./chat/words.ts";

const usePicker = later(() => import("./picker.tsx")), useRing = later(() => import("./ring.tsx"));

/** What of the two is chosen. */
export type Part = "model" | "effort";
export type Pick = { model: string } | { effort: string };

/** What a pane's program runs, and the one way it is changed from here. */
export interface ModelControl {
  at: string;
  runs: Runs;
  /** The program whose model its PC can change; null where it cannot. */
  program: string | null;
  /** What is being changed now. Its program may ask about it, which its PC answers. */
  changing: Part | null;
  /** Whether a question that waits now came up with the change. */
  asks: (question: string) => boolean;
  /** Why the last change came to nothing, until somebody looks again. */
  trouble: string | null;
  /** Which part somebody looks at. */
  open: Part | null;
  look: (part: Part | null) => void;
  change: (to: Pick) => Promise<void>;
}

const NOTHING: Runs = {};
/** What its program asks about a change its PC answers at once. A question that stays longer is for a person. */
const STAYS_MS = 2_000;

export function useModel(address: string, pane: Pane, reader: ChatReader, waits: string | undefined): ModelControl {
  const view = useSyncExternalStore(reader.subscribe, reader.view), at = `${address}/v1/panes/${encodeURIComponent(pane.id)}/model`;
  const [now, setNow] = useState<{ of: string; part: Part; waited: string | undefined; told?: true } | null>(null), [failed, setFailed] = useState<{ of: string; why: string } | null>(null), [open, setOpen] = useState<Part | null>(null);
  const look = useCallback((part: Part | null) => { setOpen(part); if (!part) setFailed(null); }, []);
  const program = view?.program ?? null, asked = useRef(waits);
  useEffect(() => { asked.current = waits; });
  const latest = useRef(0);
  const change = useCallback(async (to: Pick) => {
    if (!program) return;
    const mine = ++latest.current;
    setFailed(null);
    setNow({ of: program, part: "model" in to ? "model" : "effort", waited: asked.current });
    const receipt = await act(at, { request: uuid(), program, stop: stops.get(`${address}|${pane.id}`), ...to }).catch(() => ({ result: "unclear" as const }));
    setNow((now) => now?.of === program ? { ...now, told: true } : now);
    // what it runs now is told with the chat
    if (receipt?.result === "delivered") await reader.read();
    else if (mine === latest.current) setFailed({ of: program, why: !receipt ? t.connection.lost : receipt.result === "refused" ? t.notChanged[receipt.why] : t.changeUnclear });
    setNow((now) => now?.of === program ? null : now);
  }, [at, program, reader]);
  // what was changed in the program before says nothing about this one
  const came = now?.of === program && !now.told && waits !== now.waited ? waits : undefined, [stays, setStays] = useState<string>();
  useEffect(() => {
    if (came === undefined) return;
    const timer = setTimeout(() => setStays(came), STAYS_MS);
    return () => clearTimeout(timer);
  }, [came]);
  return { at, runs: view?.runs ?? NOTHING, program, changing: now?.of === program ? now.part : null, asks: (question) => question === came && question !== stays, trouble: failed?.of === program ? failed.why : null, open, look, change };
}

/** The maker of a model, where its name tells one that has a mark. */
export function makerOf(id: string): "claude" | "codex" | "agy" | null {
  const name = id.slice(id.lastIndexOf("/") + 1);
  return name.startsWith("claude-") ? "claude" : /^(?:gpt-|codex-|o\d+(?:-|$))/.test(name) ? "codex" : /^gemini(?:-|\s|$)/i.test(name) ? "agy" : null;
}

const BARS: Readonly<Record<string, number>> = { minimal: 1, low: 1, medium: 2, high: 3, xhigh: 4, max: 4, ultra: 4 };
/** How hard it thinks, as four bars. */
export const Bars = ({ level }: { level: string }) => <span className="flex h-3 w-3.5 flex-none items-end gap-0.5" aria-hidden>{["h-[35%]", "h-[56%]", "h-[78%]", "h-full"].map((height, i) => <i key={height} className={`flex-1 rounded-full bg-current ${height} ${i < (BARS[level] ?? 0) ? "" : "opacity-25"}`} />)}</span>;

const PILL = "flex h-8.5 min-w-0 items-center gap-2 rounded-full bg-pill px-3 text-xs text-dim";
/** What the pane runs, in the message box, and how it stands with its program; where the model can be changed from here a press opens the choice. */
export function ModelPill({ control, pane }: { control: ModelControl; pane: Pane }) {
  const { runs: { model, effort, plans, context }, program, changing, trouble, open, look } = control, picker = usePicker(), button = useRef<HTMLButtonElement>(null);
  const [slow, setSlow] = useState(false);
  // a quick change does not flicker
  useEffect(() => {
    if (!changing) return setSlow(false);
    const timer = setTimeout(() => setSlow(true), 1_000);
    return () => clearTimeout(timer);
  }, [changing]);
  const ring = useRing(plans === true || !!context), stands = ring && (plans || context) && <ring.Standing plans={plans} context={context} />;
  if (!model && !effort && !program) return stands ? <span className={PILL}>{stands}</span> : null;
  // the level goes to a second line, which is not seen, before the name loses a letter
  const inside = <><Mark agent={model && makerOf(model.id) === "agy" ? { id: "agy", name: "" } : pane.agent} size={14} />
    <span className="flex h-5 min-w-0 flex-wrap gap-x-2 overflow-hidden text-left leading-5">
      <span className={`max-w-full truncate text-text group-hover:text-strong ${!model ? "" : model.name === model.id ? "font-mono" : "font-medium"}`} title={model?.id}>{model?.name ?? t.chooseModel}</span>
      {effort && <span className="flex items-center gap-1.5" title={t.effort(effort)}><Bars level={effort} />{effort}</span>}
    </span></>;
  if (!program) return <span className={PILL}><span className="flex min-w-0 items-center gap-2" role="group" aria-label={t.modelAndEffort}>{inside}</span>{stands}</span>;
  const says = changing ? t.changing[changing] : trouble;
  return <span className={PILL}>
    <button ref={button} type="button" {...shows("model_picker")} className={`group relative -ml-3 flex h-full min-w-0 items-center gap-2 rounded-full pl-3 ${stands ? "" : "-mr-3 pr-3"} touch:after:absolute touch:after:inset-x-0 touch:after:-inset-y-1.25 aria-disabled:cursor-progress`} aria-haspopup="dialog" aria-expanded={open !== null} aria-disabled={changing !== null} title={says ?? t.changeModel} onClick={() => { if (!changing) look(open ? null : "model"); }}>
      {inside}
      {changing && slow ? <LoaderCircle size={12} className="flex-none animate-spin" /> : trouble ? <TriangleAlert size={12} className="flex-none text-blocked" /> : <ChevronDown size={12} className="flex-none" />}
      <span className="sr-only" role="status">{changing && says}</span>
    </button>
    {stands}
    {open && !changing && picker && <picker.Picker key={program} control={control} agent={pane.agent} part={open} button={button} />}
  </span>;
}
