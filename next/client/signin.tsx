import { Dialog } from "@base-ui/react/dialog";
import { Check, Copy, ExternalLink, SquareTerminal, X } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import * as z from "zod/mini";
import { serviceOf } from "./allowance.ts";
import { copy } from "./chat/code.tsx";
import { within } from "./outbox.ts";
import { TOOL } from "./parts.tsx";
import { t } from "./words.ts";

// The old host runs the program's own sign-in, where no terminal shows it, and ties it to this browser by a cookie
// (apps/host/services/usage/usage-login.ts). It is asked at its own address: it has nothing in /v1.
const Step = z.object({ url: z.nullable(z.string()), user_code: z.nullable(z.string()), wants_code: z.boolean(), ended: z.boolean(), succeeded: z.optional(z.boolean()), account: z.nullish(z.string()) });
const Failed = z.object({ error: z.object({ code: z.string(), message: z.string() }) });

const LOOK_MS = 1_000;
/** A code of Codex's page holds for 15 minutes. */
const LONGEST_MS = 16 * 60_000;

class Refused extends Error {
  constructor(message: string, readonly status: number, readonly code: string) { super(message); }
}

async function ask(path: string, body?: unknown): Promise<unknown> {
  const answer = await fetch(`/api/usage/login${path}`, { ...body === undefined ? {} : { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } }, cache: "no-store", signal: within(45_000) });
  const said: unknown = answer.status === 204 ? null : await answer.json().catch(() => null);
  if (answer.ok) return said;
  const { data } = Failed.safeParse(said);
  throw new Refused(data?.error.code === "follow_unsupported" ? t.onlyInTerminal : data?.error.message ?? t.signInFailed, answer.status, data?.error.code ?? "");
}
// also from a page that is being closed: nobody could end it afterwards
const cancel = async (login: string): Promise<void> => { await fetch("/api/usage/login/cancel", { method: "POST", keepalive: true, body: JSON.stringify({ login }), headers: { "content-type": "application/json" } }).catch(() => null); };

/** Signs the program on this PC in again to `account`, whose page may be on any device. To close it ends it. */
export function SignIn({ agent, account, done, close }: { agent: string; account: string; done: () => void; close: () => void }) {
  const name = agent === "claude" ? "Claude Code" : serviceOf(agent), login = useRef<string | null>(null);
  const [step, setStep] = useState<z.infer<typeof Step> | null>(null), [failed, setFailed] = useState<string | null>(null), [moving, setMoving] = useState(false);
  /** The code went out; `taken`: the program went on since, so that it wants one again when it asks. */
  const code = useRef({ sent: false, taken: false }), [sent, setSent] = useState(false), [sending, setSending] = useState(false), [wrong, setWrong] = useState<string | null>(null), [copied, setCopied] = useState(false);

  useEffect(() => {
    let over = false;
    const stop = (): void => { over = true; if (login.current) void cancel(login.current); login.current = null; };
    const follow = async (): Promise<void> => {
      const { login_id: id } = z.object({ login_id: z.string() }).parse(await ask("", { provider: agent, account, follow: true }));
      if (over) return cancel(id);
      login.current = id;
      for (let misses = 0, until = Date.now() + LONGEST_MS; login.current === id;) {
        const now = await ask(`/prompt?login=${id}`).then((told) => Step.parse(told), (error: unknown) => {
          misses += 1;
          if (misses > 2 || error instanceof Refused && error.status === 404) throw error instanceof Refused ? error : new Error(t.signInLost);
          return null;
        });
        if (over || login.current !== id) return;
        if (now) {
          misses = 0;
          if (!now.wants_code) code.current.taken = true;
          else if (code.current.sent && code.current.taken) { code.current.sent = false; setSent(false); setWrong(t.codeAgain); }
          setStep(now);
          if (now.ended) { login.current = null; if (now.succeeded) done(); return; }
        }
        if (Date.now() > until) throw new Error(t.signInSlow);
        await new Promise((next) => setTimeout(next, LOOK_MS));
      }
    };
    follow().catch((error: unknown) => { if (!over) setFailed(error instanceof Refused || error instanceof Error && [t.signInLost, t.signInSlow].includes(error.message) ? error.message : t.signInFailed); });
    addEventListener("pagehide", stop);
    return () => { removeEventListener("pagehide", stop); stop(); };
  }, []);

  /** The same sign-in in a terminal, which everybody sees who sees this PC's terminals. */
  const inTerminal = async (): Promise<void> => {
    const id = login.current;
    login.current = null;
    setMoving(true);
    try {
      // two of them would write to one place
      if (id) await cancel(id);
      location.assign(`/next/pane/${encodeURIComponent(z.object({ pane_id: z.string() }).parse(await ask("", { provider: agent, account })).pane_id)}`);
    } catch (error) { setMoving(false); setFailed(error instanceof Refused ? error.message : t.signInFailed); }
  };
  const send = async (field: HTMLInputElement): Promise<void> => {
    setSending(true);
    setWrong(null);
    try {
      code.current.taken = false;
      await ask("/code", { login: login.current, code: field.value.trim() });
      // nothing keeps it
      field.value = "";
      code.current.sent = true;
      setSent(true);
    } catch (error) { setWrong(error instanceof Refused ? error.message : t.codeFailed); }
    setSending(false);
  };

  const over = failed !== null || step?.ended === true, main = "flex min-h-8.5 items-center gap-2 self-start rounded-md bg-primary px-4 font-medium text-on-primary disabled:opacity-50 touch:min-h-11";
  const body = (): ReactNode => {
    if (moving) return <p role="status">{t.signInStarts}</p>;
    if (failed !== null) return <p className="text-blocked" role="alert">{failed}</p>;
    if (step?.ended) return step.succeeded ? <p role="status">{t.signedIn(step.account ?? null)}</p> : <p className="text-blocked" role="alert">{t.notSignedIn}</p>;
    if (!step?.url) return <p role="status">{step ? t.signInPage(name) : t.signInStarts}</p>;
    return <>
      <p>{step.user_code !== null && "1. "}{t.openAndSignIn}</p>
      <div className="flex flex-col gap-1.5"><a className={main} href={step.url} target="_blank" rel="noreferrer"><ExternalLink size={16} />{t.openSignInPage}</a><small className="text-xs text-dim">{new URL(step.url).host}</small></div>
      {step.user_code !== null && <>
        <p>{`2. ${t.enterCode}`}</p>
        <p className="flex items-center gap-2"><code className="rounded-md border border-hair bg-input px-3 py-2 font-mono text-lg tracking-widest select-all">{step.user_code}</code>
          <button type="button" className={TOOL} aria-label={copied ? t.copied : t.copyCode} title={t.copyCode} onClick={() => { void copy(step.user_code!).then(setCopied); }}>{copied ? <Check size={16} className="text-done" /> : <Copy size={16} />}</button></p>
        <p className="text-dim" role="status">{t.waitsForPage}</p></>}
      {step.wants_code && !sent && <form className="flex flex-col gap-2.5" onSubmit={(event) => { event.preventDefault(); if (!sending) void send(event.currentTarget.elements.namedItem("code") as HTMLInputElement); }}>
        <label className="flex flex-col gap-1.5">{t.pasteCode}<input name="code" required maxLength={2048} autoComplete="off" spellCheck={false} className="h-8.5 w-full rounded-md border border-line-strong bg-input px-3 text-text outline-none focus:border-accent touch:h-11 touch:text-lg" /></label>
        {wrong && <p className="text-blocked" role="alert">{wrong}</p>}
        <button className={main} disabled={sending}>{sending ? t.sending : t.sendCode}</button></form>}
      {(sent || step.user_code === null && !step.wants_code) && <p className="text-dim" role="status">{t.signInEnds}</p>}
    </>;
  };
  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) close(); }}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-20 bg-scrim" />
        <Dialog.Viewport className="fixed inset-0 z-20 flex items-center justify-center p-3">
          <Dialog.Popup className="flex max-h-full w-110 min-w-0 flex-col overflow-hidden rounded-lg border border-hair-strong bg-panel text-sm text-text shadow-menu outline-none">
            <header className="flex flex-none items-center justify-between border-b border-hair py-2 pr-2 pl-4"><Dialog.Title className="font-semibold text-strong">{t.signInTo(name)}</Dialog.Title>
              <Dialog.Close className={`${TOOL} text-dim`} aria-label={t.close}><X size={18} /></Dialog.Close></header>
            <div className="flex min-h-0 flex-col gap-3.5 overflow-y-auto p-4">{body()}</div>
            {!moving && (over || step) && <footer className="flex flex-none items-center justify-end gap-2 border-t border-hair p-3">
              {!step?.ended && <button type="button" className="flex min-h-8.5 items-center gap-2 rounded-md px-3 text-dim hover:bg-hover touch:min-h-11" onClick={() => void inTerminal()}><SquareTerminal size={16} />{t.inTerminal}</button>}
              {over && <Dialog.Close className={main}>{t.finish}</Dialog.Close>}</footer>}
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
