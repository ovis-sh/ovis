import { Send, Square } from "lucide-react";
import { useEffect, useState } from "react";
import { Chat, entriesIn, Receipt, type Entry, type Pane, type Question } from "../../protocol/v1.ts";
import type { ScreenProps } from "../main.tsx";
import { PaneScreen } from "./pane.tsx";
import { collieOf, isOn } from "../pcs.ts";
import { fetch } from "../way.ts";
import { t } from "../words.ts";

const wordsOf = (entry: Entry): string | null => entry.type === "user" || entry.type === "text" || entry.type === "thinking" ? entry.text : entry.type === "note" ? entry.text : null;

/** The first Collie chat. It deliberately uses a small client surface while the normal chat remains lazy. */
export function CollieScreen({ pcs, at, outbox, drafts, read }: ScreenProps) {
  const pc = pcs.find((one) => one.address === at["pc"]), collie = pc && collieOf(pc), pane = collie?.pane;
  const state = pane === null || pane === undefined ? undefined : pc?.entities.get(`pane:${pane}`) as Pane | undefined;
  const [chat, setChat] = useState<Chat | null>(null), [draft, setDraft] = useState(""), [error, setError] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const [question, setQuestion] = useState<Question | null>(null);
  const address = at["pc"] ?? "";
  const endpoint = pane === null || pane === undefined ? null : `${address}/v1/panes/${encodeURIComponent(pane)}`;
  useEffect(() => {
    if (!endpoint) return;
    let live = true;
    const read = async (): Promise<void> => {
      try {
        const response = await fetch(`${endpoint}/chat?once`);
        if (response.ok && live) { const value = Chat.parse(await response.json()); setChat({ ...value, entries: entriesIn(value.entries) }); }
      } catch { if (live) setError(t.collieLoadFailed); }
    };
    void read();
    const timer = setInterval(read, 1_000);
    return () => { live = false; clearInterval(timer); };
  }, [endpoint]);
  useEffect(() => {
    const found = (pc && pane !== undefined ? [...pc.entities.values()].find((entity): entity is Question => entity.kind === "question" && entity.pane === pane) : undefined) ?? null;
    setQuestion(found);
  }, [pc, pane]);
  const send = async (): Promise<void> => {
    const text = draft.trim();
    if (!text || busy) return;
    setBusy(true); setError(null);
    try {
      const request = crypto.randomUUID();
      const response = await fetch(endpoint ? `${endpoint}/message` : `${address}/v1/collie`, { method: "POST", body: JSON.stringify(endpoint ? { request, conversation: chat?.conversation ?? null, text, files: [] } : { request, act: "wake", text }) });
      if (!response.ok) throw new Error("message");
      const receipt = Receipt.parse(await response.json());
      if (receipt.result === "delivered") setDraft("");
      else setError(receipt.result === "refused" && receipt.why === "no_agent" ? receipt.message ?? t.collieSignIn : receipt.result === "refused" && receipt.why === "question" ? t.collieQuestion : receipt.result === "unclear" ? t.collieUnclear : t.collieSendFailed);
    } catch { setError(t.collieSendFailed); }
    finally { setBusy(false); }
  };
  const answer = async (option: string): Promise<void> => {
    if (!endpoint || !question) return;
    await fetch(`${endpoint}/answer`, { method: "POST", body: JSON.stringify({ request: crypto.randomUUID(), question: question.id, options: [option], text: null }) });
  };
  const stop = async (): Promise<void> => {
    if (!endpoint) return;
    await fetch(`${endpoint}/stop`, { method: "POST", body: JSON.stringify({ request: crypto.randomUUID() }) });
  };
  if (pane !== null && pane !== undefined) return <PaneScreen {...({ pcs, at: { ...at, pane }, path: "/collie", outbox, drafts, read, covered: false } as unknown as ScreenProps)} />;
  if (!pc || !collie) return <main className="flex h-full items-center justify-center p-8 text-dim">{t.collieUnavailable}</main>;
  return <main className="flex h-full min-h-0 flex-col bg-panel" aria-label={t.collieName}>
    <header className="flex flex-none items-center border-b border-hair px-safe-4 py-3"><div><h1 className="font-semibold text-strong">{t.collieName}</h1><p className="text-xs text-dim">{collie.away ? t.collieAway : t.collieGreeting}</p></div></header>
    <div className="min-h-0 flex-1 overflow-auto px-safe-4 py-4">
      {!chat?.entries.length && <p className="mx-auto max-w-prose py-12 text-center text-dim">{isOn(pc) ? t.collieWelcome : t.connection[pc.connection]}</p>}
      <div className="mx-auto flex max-w-prose flex-col gap-3">{chat?.entries.map((entry) => { const text = wordsOf(entry); return text ? <article key={entry.id} className={`rounded-lg px-3 py-2 ${entry.type === "user" ? "ml-8 bg-row" : "mr-8 bg-chrome"}`}><p className="whitespace-pre-wrap">{text}</p></article> : null; })}{pc.live && pc.live.pane === String(pane) && pc.live.text && <article className="mr-8 rounded-lg bg-chrome px-3 py-2"><p className="whitespace-pre-wrap">{pc.live.text}</p></article>}</div>
      {question && <div className="mx-auto mt-4 max-w-prose rounded-lg border border-accent p-3"><p className="mb-2 font-medium">{question.text}</p><div className="flex flex-wrap gap-2">{question.options.map((option) => <button key={option.id} type="button" className="rounded-md bg-row px-3 py-2 hover:bg-row-hover" onClick={() => void answer(option.id)}>{option.label}</button>)}</div></div>}
      {error && <p className="mx-auto max-w-prose py-2 text-sm text-bad">{error}</p>}
    </div>
    <form className="flex flex-none gap-2 border-t border-hair p-3" onSubmit={(event) => { event.preventDefault(); void send(); }}>
      <textarea className="min-h-11 min-w-0 flex-1 resize-none rounded-md bg-row-hover p-2 outline-accent" value={draft} onChange={(event) => setDraft(event.target.value)} placeholder={t.colliePlaceholder} aria-label={t.colliePlaceholder} disabled={!isOn(pc)} />
      {state?.status === "working" && <button type="button" className="grid size-11 flex-none place-items-center rounded-md bg-row text-text" onClick={() => void stop()} aria-label={t.collieStop}><Square size={16} /></button>}
      <button type="submit" className="grid size-11 flex-none place-items-center rounded-md bg-accent text-white disabled:opacity-40" disabled={!draft.trim() || busy || !isOn(pc)} aria-label={t.send}>{busy ? <Square size={16} /> : <Send size={16} />}</button>
    </form>
  </main>;
}
