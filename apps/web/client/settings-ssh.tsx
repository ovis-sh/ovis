import { ExternalLink, LoaderCircle, Server } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { Command } from "./settings-connect.tsx";
import { dw } from "./settings-devices-words.ts";
import { BTN, BTN_PRIMARY, INPUT } from "./settings-parts.tsx";
import { ssh } from "./ssh-words.ts";
import { fetch } from "./way.ts";

interface Known { name: string; destination: string; detail: string | null }
interface Trouble { why: string; said?: string | undefined; command?: string | undefined }
/** Where Tailscale has a login over SSH approved: the only address of what a PC or ssh says that is made a link. */
const APPROVES = /https:\/\/login\.tailscale\.com\/[\w/.-]+/;
const HEADERS = { "content-type": "application/json", "x-herdr-machine": "1", "x-herdr-update": "1" };

/** What ends it, or what is known of it: the words for `why`, the command for a terminal, and what ssh said itself. */
export function SshTrouble({ why, said, command, children }: Trouble & { /** What a press does about it, before what is done by hand. */ children?: ReactNode }) {
  const link = why === "approval" && said && APPROVES.exec(said)?.[0];
  return <div className="flex flex-col items-start gap-2">
    <p role="alert" className="text-xs text-blocked">{ssh.why[why] ?? ssh.failed}</p>
    {link && <a className={BTN} href={link} target="_blank" rel="noreferrer"><ExternalLink size={14} aria-hidden="true" />{ssh.approve}</a>}
    {children}
    {command && <><p className="text-xs text-dim">{why === "no_ovis" || why === "install" ? ssh.runThere : ssh.run}</p><Command text={command} /></>}
    {said && !link && <Said text={said} />}
  </div>;
}
const Said = ({ text }: { text: string }) => <pre className="scrolls max-h-32 self-stretch rounded-md border border-hair bg-well px-3 py-2 font-mono text-xs whitespace-pre-wrap text-dim wrap-anywhere">{text}</pre>;

/** Add PC over SSH: one of those this PC knows, or where ssh is to go. The PC goes on with it by itself, and is asked again until it is done. */
export function SshWay() {
  const [known, setKnown] = useState<readonly Known[]>([]), [to, setTo] = useState("");
  const [now, setNow] = useState<{ to: string; installs: boolean; said?: string | undefined } | null>(null), [trouble, setTrouble] = useState<Trouble & { to: string } | null>(null), [done, setDone] = useState<string | null>(null);
  const isHere = useRef(true);
  useEffect(() => {
    isHere.current = true;
    void fetch("/api/machines/ssh-candidates", { cache: "no-store" }).then(async (r) => { if (r.ok) { const { pcs } = await r.json() as { pcs: Known[] }; if (isHere.current) setKnown(pcs); } }, () => {});
    return () => { isHere.current = false; };
  }, []);
  const connect = async (destination: string, installs = false): Promise<void> => {
    if (now || !destination) return;
    setTrouble(null); setDone(null); setNow({ to: destination, installs });
    try {
      for (;;) {
        const r = await fetch("/api/machines/ssh", { method: "POST", headers: HEADERS, body: JSON.stringify({ destination, ...(installs ? { install: true } : {}) }) });
        const answer = await r.json() as { machine?: { name: string }; said?: string; error?: { code?: string; said?: string; command?: string } };
        // the PC is added all the same: whoever asks for it again hears of it
        if (!isHere.current) return;
        if (r.status === 202) { setNow({ to: destination, installs, said: answer.said }); continue; }
        if (answer.machine) { setTo(""); setDone(dw.devices.pcAdded(answer.machine.name)); }
        else setTrouble({ to: destination, why: answer.error?.code?.replace(/^ssh_pc_/, "") ?? "", said: answer.error?.said, command: answer.error?.command });
        break;
      }
    } catch { if (isHere.current) setTrouble({ to: destination, why: "" }); }
    if (isHere.current) setNow(null);
  };
  const approves = now?.said && APPROVES.exec(now.said)?.[0];
  return <div className="flex flex-col gap-4">
    <form className="flex flex-col gap-2.5" onSubmit={(e: FormEvent) => { e.preventDefault(); void connect(to.trim()); }}>
      <p className="text-xs text-dim">{ssh.desc}</p>
      <label className="flex flex-col gap-1 text-xs font-medium text-strong">{ssh.to}<input className={`${INPUT} font-mono`} type="text" value={to} placeholder={ssh.such} disabled={now !== null} autoComplete="off" spellCheck={false} autoCapitalize="off" autoCorrect="off" onChange={(e) => { setTrouble(null); setDone(null); setTo(e.target.value); }} /></label>
      <div className="pt-1"><button type="submit" className={BTN_PRIMARY} disabled={!to.trim() || now !== null}>{now ? dw.devices.connectingPc : dw.devices.connectPc}</button></div>
    </form>
    {now && <div className="flex flex-col items-start gap-2" role="status">
      <p className="flex items-center gap-2 text-xs text-strong"><LoaderCircle size={14} className="flex-none animate-spin text-accent" aria-hidden="true" />{(now.installs ? ssh.installs : ssh.connects)(now.to)}</p>
      {approves ? <><p className="text-xs text-dim">{ssh.why["approval"]}</p><a className={BTN} href={approves} target="_blank" rel="noreferrer"><ExternalLink size={14} aria-hidden="true" />{ssh.approve}</a></> : now.said && <Said text={now.said} />}
    </div>}
    {done && <p role="status" className="text-xs text-done">{done}</p>}
    {trouble && <SshTrouble why={trouble.why} said={trouble.said} command={trouble.command}>
      {trouble.why === "no_ovis" && <><button type="button" className={BTN_PRIMARY} onClick={() => void connect(trouble.to, true)}>{ssh.install}</button><p className="text-xs text-dim">{ssh.installNote}</p></>}
    </SshTrouble>}
    {known.length > 0 && <section className="flex flex-col gap-1.5">
      <h3 className="text-xs font-semibold text-strong">{ssh.known}</h3>
      <ul className="divide-y divide-hair rounded-md border border-hair">{known.map((pc) => <li key={pc.destination}>
        <button type="button" disabled={now !== null} className="flex min-h-10 w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-hover disabled:opacity-50 touch:min-h-11" onClick={() => { setTo(pc.destination); void connect(pc.destination); }}>
          <Server size={14} className="flex-none text-dim" aria-hidden="true" /><span className="min-w-0 flex-1"><span className="block text-sm text-strong wrap-anywhere">{pc.name}</span>{pc.detail && pc.detail !== pc.name && <span className="block text-xs text-dim wrap-anywhere">{pc.detail}</span>}</span>
        </button></li>)}</ul>
    </section>}
  </div>;
}
