import { type ReactNode, useState, useSyncExternalStore } from "react";
import type { Limit, Pane, Status, Workspace } from "../../protocol/v1.ts";
import logoDark from "../logo-dark.png";
import logoLight from "../logo-light.png";
import type { ScreenProps } from "../main.tsx";
import { isTrouble, type Sent } from "../outbox.ts";
import { Icon, Mark, useNow } from "../parts.tsx";
import type { PcView } from "../pc.ts";
import { linkTo, panesOf, pcOf, questionIn, workspacesOf } from "../pcs.ts";
import { isRead } from "../read.ts";
import { ago, clock, lasted, t } from "../words.ts";

/** A pane where it stands. */
interface Place { pc: PcView; workspace: Workspace; pane: Pane }

/** The PCs, what waits for a person first, then all workspaces in the order each PC has them. `chosen` is the pane shown beside it. */
export function List({ pcs, outbox, read, chosen }: ScreenProps & { chosen?: string | undefined }) {
  const now = useNow();
  const sent = useSyncExternalStore(outbox.subscribe, outbox.items);
  const seen = useSyncExternalStore(read.subscribe, read.panes);
  const [only, setOnly] = useState<string | null>(null);
  const [wanted, setWanted] = useState("");
  const many = pcs.length > 1;

  const word = wanted.trim().toLowerCase();
  const fits = ({ pc, workspace, pane }: Place): boolean =>
    (only === null || only === pc.address) && (!word || [pane.title, pane.agent?.name, workspace.name, pcOf(pc)?.name].some((text) => text?.toLowerCase().includes(word)));
  const all: Place[] = pcs.flatMap((pc) => workspacesOf(pc).flatMap((workspace) => panesOf(pc, workspace).map((pane) => ({ pc, workspace, pane }))));
  const places = all.filter(fits);
  /** Finished and looked at on this device is as good as at rest. */
  const statusOf = ({ pc, pane }: Place): Status => isRead(seen, `${pc.address}|${pane.id}`, pane) ? "idle" : pane.status;
  const asked = ({ pc, pane }: Place): number => questionIn(pc, pane.id)?.asked ?? pane.since ?? 0;
  // the one that has waited longest leads and new ones come in after it: nothing moves under a thumb
  const waiting = (["blocked", "done"] as const).flatMap((status) => places.filter((place) => place.pane.agent && statusOf(place) === status).sort((a, b) => asked(a) - asked(b)));
  const groups = pcs.flatMap((pc) => workspacesOf(pc).map((workspace) => ({ pc, workspace, places: places.filter((place) => place.pc === pc && place.workspace === workspace) })))
    .filter(({ pc, places }) => places.length > 0 || (!word && (only === null || only === pc.address)));
  const limits = pcs.flatMap(({ entities }) => [...entities.values()].filter((entity): entity is Limit => entity.kind === "limit"));

  if (pcs[0]!.connection === "signed_out") return <main className="list"><p>{t.signIn} <a href="/">{t.openOvis}</a></p></main>;
  return (
    <main className="list">
      <header>
        <img className="for-dark" src={logoDark} alt="Ovis" height="32" /><img className="for-light" src={logoLight} alt="Ovis" height="32" />
        <Connections pcs={pcs} />
        <a href="/" aria-label={t.settings}><Icon name="settings" size={24} /></a>
      </header>
      {many && <nav className="chips" aria-label={t.allPcs}>{[null, ...pcs].map((pc) => (
        <button key={pc?.address ?? "all"} type="button" aria-pressed={only === (pc?.address ?? null)} onClick={() => setOnly(pc?.address ?? null)}>{pc ? pcOf(pc)?.name ?? "…" : t.allPcs}</button>
      ))}</nav>}
      <div className="scroll">
        {waiting.length > 0 && <section>
          <h2>{t.waitingForYou}</h2>
          <ul className="waiting">{waiting.map((place) => <Waiting key={keyOf(place)} place={place} now={now} status={statusOf(place)} sent={sent} />)}</ul>
        </section>}
        <section>
          <h2>{t.workspaces}</h2>
          {groups.length === 0 && pcs.some(({ seen }) => seen !== null) && <p className="quiet">{word ? t.nothingFound : t.nothingOpen}</p>}
          {groups.map(({ pc, workspace, places }) => <section key={`${pc.address}|${workspace.id}`} className={`workspace ${isOn(pc) ? "" : "stale"}`}>
            <h3><Icon name="folder" size={19} /><span>{workspace.name}</span>{many && <small>{pcOf(pc)?.name}{!isOn(pc) && pc.seen !== null && ` · ${t.lastSeen(clock(pc.seen))}`}</small>}</h3>
            <ul>{places.map((place) => <li key={place.pane.id}>
              <a href={linkTo(pc, place.pane.id)} aria-current={chosen === keyOf(place) ? "page" : undefined}>
                <Mark agent={place.pane.agent} size={20} /><span className="title">{place.pane.title}</span><State place={place} now={now} status={statusOf(place)} sent={sent} />
              </a>
            </li>)}</ul>
          </section>)}
        </section>
      </div>
      <footer>
        {limits.length > 0 && <p className="limits"><span>{t.left}</span>{limits.map((limit) => <Left key={limit.id} limit={limit} />)}</p>}
        <label className="search"><Icon name="search" size={20} /><input type="search" value={wanted} placeholder={t.search} aria-label={t.search} onChange={(event) => setWanted(event.target.value)} /></label>
      </footer>
    </main>
  );
}

const keyOf = ({ pc, pane }: Place): string => `${pc.address}|${pane.id}`;
const troubleIn = (sent: readonly Sent[], { pc, pane }: Place): boolean => sent.some((item) => item.address === pc.address && item.pane === pane.id && isTrouble(item));
const openIn = (sent: readonly Sent[], { pc, pane }: Place): boolean => sent.some((item) => item.address === pc.address && item.pane === pane.id && item.state === "waiting");

const isOn = ({ connection, brief }: PcView): boolean => connection === "live" || brief;

/** Why the rows of a PC may not be what it shows now. It stands in the header, where it comes and goes without moving a row. */
function Connections({ pcs }: { pcs: readonly PcView[] }) {
  const said = new Map<string, PcView[]>();
  // two reasons fit: what is gone stands before what may be here in a moment
  const rank = (pc: PcView): number => isOn(pc) ? 1 : pc.connection === "connecting" ? 2 : 0;
  for (const pc of [...pcs].sort((a, b) => rank(a) - rank(b))) {
    const entity = pcOf(pc);
    const why = isOn(pc) ? entity?.problem && t.runtimeSilent(entity.runtime) : pc.connection === "connecting" ? t.connecting : t.noConnection;
    if (why) said.set(why, [...said.get(why) ?? [], pc]);
  }
  // of several PCs each says it at its workspaces
  const last = ([pc, other]: PcView[]): string => !other && !isOn(pc!) && pc!.seen !== null ? ` · ${t.lastSeen(clock(pc!.seen))}` : "";
  return <p className="connections" role="status">{[...said].map(([why, those]) => (
    <span key={why}>{why}{pcs.length > 1 && <>: <b>{those.map((pc) => pcOf(pc)?.name ?? pc.address).join(", ")}</b></>}{last(those)}</span>
  ))}</p>;
}

function State({ place, now, status, sent }: { place: Place; now: number; status: Status; sent: readonly Sent[] }): ReactNode {
  const { pane } = place;
  if (troubleIn(sent, place)) return <em className="state blocked">{t.notHandedOver}</em>;
  if (openIn(sent, place)) return <em className="state idle">{t.unsent}</em>;
  // nobody tells the status of a plain terminal
  if (!pane.agent) return null;
  const time = pane.since === undefined ? null : lasted(now - pane.since);
  switch (status) {
    case "blocked": return <em className="state blocked">{t.question}</em>;
    case "done": return <em className="state done">{t.done}</em>;
    case "working": return <em className="state working">{time ? t.workingFor(time) : t.working}</em>;
    case "idle": return time && <em className="state idle">{time}</em>;
    case "unknown": return null;
  }
}

function Waiting({ place, now, status, sent }: { place: Place; now: number; status: Status; sent: readonly Sent[] }) {
  const { pc, pane } = place;
  const question = questionIn(pc, pane.id);
  const at = question?.asked ?? pane.since;
  return (
    <li><a className={status} href={linkTo(pc, pane.id)}>
      <p><Mark agent={pane.agent} size={24} /><b>{pane.title}</b>{at !== undefined && <small>{ago(at, now)}</small>}</p>
      <p>{status === "done" ? pane.said ?? t.finished : question ? <>{question.text} {question.about && <code>{question.about.trim().split("\n").at(-1)}</code>}</> : t.question}</p>
      {troubleIn(sent, place) && <p className="bad">{t.notHandedOver}</p>}
    </a></li>
  );
}

/** The part of an account's allowance that is left, of the window that ends it first. */
function Left({ limit }: { limit: Limit }) {
  const left = Math.round(100 * (1 - Math.max(0, ...limit.windows.map(({ used }) => used))));
  return <span className={left <= 20 ? "low" : undefined} title={limit.account}><Mark agent={{ id: limit.agent, name: limit.agent }} size={15} />{left}%</span>;
}
