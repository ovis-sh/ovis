import { X } from "lucide-react";
import { type ReactNode, useState } from "react";
import { type Again, Begun, Failure, type Stopped as Told } from "../protocol/v1.ts";
import { within } from "./outbox.ts";
import { Mark, TOOL } from "./parts.tsx";
import type { PcView } from "./pc.ts";
import { linkToNew, paneOf, pcOf, shownOf, stoppedIn, workspacesOf } from "./pcs.ts";
import { shows } from "./used.ts";
import { fetch } from "./way.ts";
import { clock, language, t } from "./words.ts";

/** The agents a restart ended, offered as today's client does: each starts anew in its own terminal, and only when somebody asks. An earlier conversation is gone on with from the form of new work. */

const WORDS = {
  en: {
    stopped: (n: number) => n === 1 ? "1 agent session was stopped by the restart." : `${n} agent sessions were stopped by the restart.`, all: "Restore all", choose: "Choose…", later: "Not now", restore: "Restore", restoring: "Restoring…", list: "Stopped agent sessions", earlier: "Earlier sessions…",
    in: (agent: string, folder: string) => `${agent} in ${folder}`, about: (when: string) => `last seen ${when} · Starts new`, here: (agent: string, when: string) => `${agent} ran here until the restart (last seen ${when}). Restore starts it new.`,
    left: (n: number, why: string) => `Not restored: ${n}. ${why}`, unsure: "Its start did not answer. Look at the terminal before trying again.",
  },
  ko: {
    stopped: (n: number) => `재시작으로 에이전트 세션 ${n}개가 멈췄어요.`, all: "모두 복원", choose: "골라서 복원…", later: "나중에", restore: "복원", restoring: "복원하는 중…", list: "멈춘 에이전트 세션", earlier: "이전 세션…",
    in: (agent: string, folder: string) => `${folder}의 ${agent}`, about: (when: string) => `마지막 확인 ${when} · 새로 시작`, here: (agent: string, when: string) => `${agent}: 재시작 전까지 여기서 실행 중이었어요(마지막 확인 ${when}). 복원하면 새로 시작해요.`,
    left: (n: number, why: string) => `복원하지 못함: ${n}개. ${why}`, unsure: "시작 응답이 오지 않았어요. 다시 하기 전에 터미널을 확인하세요.",
  },
}[language];

type Offer = Told["panes"][number] & { pc: PcView; restart: string };
const offersOf = (pc: PcView): Offer[] => stoppedIn(pc).map((one) => ({ ...one, pc, restart: pcOf(pc)!.stopped!.restart }));

/** Each start waits for the shell of its terminal, one after the other. */
const PATIENCE_MS = 120_000;

/** Asks a PC, once: the list tells what became of an ask nobody answered. */
async function again({ address }: PcView, asked: Again): Promise<Begun["panes"]> {
  const all = (result: "refused" | "unsure", why?: string): Begun["panes"] => asked.panes.map((pane) => ({ pane, result, why }));
  try {
    const answer = await fetch(`${address}/v1/stopped`, { method: "POST", body: JSON.stringify(asked), signal: within(PATIENCE_MS) });
    if (answer.status === 503) return all("refused", t.connection.lost);
    const said: unknown = await answer.json();
    if (answer.ok) return Begun.parse(said).panes;
    return answer.status > 500 ? all("unsure") : all("refused", Failure.parse(said).error.message);
  } catch { return all("unsure"); }
}

/** What is asked of the offers, and what is left to say of it. */
function useAsk(): { busy: boolean; said: string | null; forget: () => void; act: (what: Again["do"], offers: readonly Offer[]) => Promise<void> } {
  const [busy, setBusy] = useState(false), [said, setSaid] = useState<string | null>(null);
  return { busy, said, forget: () => setSaid(null), act: async (what, offers) => {
    setBusy(true);
    const of = [...new Set(offers.map(({ pc }) => pc))].map((pc) => again(pc, { restart: pcOf(pc)!.stopped!.restart, do: what, panes: offers.filter((one) => one.pc === pc).map(({ pane }) => pane) }));
    const not = (await Promise.all(of)).flat().filter(({ result }) => result === "refused" || result === "unsure"), first = not[0];
    setSaid(first ? WORDS.left(not.length, first.result === "unsure" ? WORDS.unsure : first.why ?? "") : null);
    setBusy(false);
  } };
}

const BUTTON = "min-h-7 flex-none rounded-md px-2.5 text-xs font-semibold disabled:opacity-50 touch:min-h-11 touch:px-3 touch:text-sm";
const FIRST = `${BUTTON} border border-line-strong bg-box text-strong hover:bg-hover`, QUIET = `${BUTTON} text-text hover:bg-hover`;
const Line = ({ children, ...rest }: { children: ReactNode; "data-shown"?: string }) => <div role="status" className="flex flex-none flex-wrap items-center gap-x-2 gap-y-1 border-b border-hair bg-notice-soft px-safe-3 py-1.5 text-sm text-strong" {...rest}>{children}</div>;
const nameOf = (folder: string): string => folder.split(/[\\/]/).filter(Boolean).at(-1) ?? folder;

/** Where one goes on with a conversation of the folder the agent was in. */
function Earlier({ pc, pane }: Offer) {
  const workspace = workspacesOf(pc).find(({ panes }) => panes.includes(pane));
  return workspace && <a className={`${QUIET} grid place-items-center`} href={linkToNew(pc, workspace.id)}>{WORDS.earlier}</a>;
}

/** Of all PCs in one line, on top of what is open. */
export function StoppedAll({ pcs }: { pcs: readonly PcView[] }) {
  const { busy, said, forget, act } = useAsk(), [choosing, setChoosing] = useState(false);
  const offers = shownOf(pcs).flatMap(offersOf), many = pcs.length > 1;
  if (offers.length === 0) return said && <Line><span className="min-w-0 flex-1">{said}</span><button type="button" className={TOOL} aria-label={t.dismiss} onClick={forget}><X size={16} /></button></Line>;
  return <Line {...offers.some(({ pc }) => pc.address === "") && shows("stopped_sessions")}>
    <span className="min-w-48 flex-1">{WORDS.stopped(offers.length)}</span>
    <span className="flex flex-wrap gap-1">
      <button type="button" className={FIRST} disabled={busy} onClick={() => void act("start", offers)}>{busy ? WORDS.restoring : WORDS.all}</button>
      <button type="button" className={QUIET} disabled={busy} aria-expanded={choosing} onClick={() => setChoosing(!choosing)}>{WORDS.choose}</button>
      <button type="button" className={QUIET} disabled={busy} onClick={() => void act("leave", offers)}>{WORDS.later}</button>
    </span>
    {said && <p className="basis-full text-blocked" role="alert">{said}</p>}
    {choosing && <ul className="max-h-[40vh] basis-full overflow-y-auto overscroll-contain" aria-label={WORDS.list}>{offers.map((one) => <li key={`${one.pc.address}|${one.pane}`} className="flex flex-wrap items-center gap-x-2 py-0.5">
      <Mark agent={one.agent} /><span className="flex min-w-40 flex-1 flex-wrap items-baseline gap-x-2"><span>{many && `${one.pc.name} · `}{WORDS.in(one.agent.name, nameOf(paneOf(one.pc, one.pane)!.folder))}</span><small className="text-xs text-dim">{WORDS.about(clock(one.at))}</small></span>
      <Earlier {...one} /><button type="button" className={FIRST} disabled={busy} onClick={() => void act("start", [one])}>{WORDS.restore}</button>
    </li>)}</ul>}
  </Line>;
}

/** Over the terminal it ran in. */
export function StoppedHere({ pc, pane }: { pc: PcView; pane: string }) {
  const { busy, said, forget, act } = useAsk(), one = offersOf(pc).find((offer) => offer.pane === pane);
  if (!one) return said && <Line><span className="min-w-0 flex-1">{said}</span><button type="button" className={TOOL} aria-label={t.dismiss} onClick={forget}><X size={16} /></button></Line>;
  return <Line>
    <span className="min-w-48 flex-1">{WORDS.here(one.agent.name, clock(one.at))}{said && <b className="block font-normal text-blocked" role="alert">{said}</b>}</span>
    <Earlier {...one} /><button type="button" className={FIRST} disabled={busy} onClick={() => void act("start", [one])}>{busy ? WORDS.restoring : WORDS.restore}</button>
  </Line>;
}
