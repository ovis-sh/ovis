import { Dialog } from "@base-ui/react/dialog";
import { ArrowUpDown, BookOpen, Bot, Box, CalendarClock, Check, ChevronDown, ChevronRight, Compass, Copy, ExternalLink, Gauge, History, Lock, MessageSquare, Monitor, RotateCw, ShieldOff, SquareTerminal, Users, X } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { UPDATE_HEADER } from "../protocol/preferences.ts";
import { AGENT_PERMISSIONS, agentDisplayName, ALL_USAGE_MACHINES, CLAUDE_LAUNCH_MODES, CODEX_LAUNCH_MODES, MIN_HC_VERSION, MODEL_ALIASES, MODEL_NAME, modelCapability, PERMISSION_ON, skipPermission, SUPPORTED_AGENT_KINDS, supportedHcVersion, type AgentCatalogResponse, type AgentCatalogRow, type AgentIntegration, type AgentModelsResponse, type AgentSkillsChange, type AgentSkillsResponse, type RuntimeHealth, type RuntimeName, type StatuslineState } from "../protocol/settings-agents.ts";
import type { Limit } from "../protocol/v1.ts";
import { copy } from "./copy.ts";
import { later } from "./later.ts";
import { within } from "./outbox.ts";
import { Mark, settingsLink, TOOL } from "./parts.tsx";
import type { PcView } from "./pc.ts";
import { pcOf } from "./pcs.ts";
import { pending, set, settings } from "./settings.ts";
import { BTN, Card, Choice, INPUT, Row, Segmented, SwitchRow, Toggle } from "./settings-screen.tsx";
import { isHeard, sharedValue } from "./settings-sync.ts";
import { fetch } from "./way.ts";
import { language, t } from "./words.ts";
import type { AgentsSettingsWords } from "./words/settings/agents-en.ts";

export type AgentSettingsPageId = "agents" | "permissions" | "models" | "usage" | "runtime" | "experimental";
const useSignIn = later(() => import("./signin.tsx"));
const useWords = later(async () => (language === "ko" ? await import("./words/settings/agents-ko.ts") : await import("./words/settings/agents-en.ts")).agentsWords);
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v), rawText = (v: unknown): string => typeof v === "string" ? v : JSON.stringify(v);
const apiPath = (pc: PcView, sub: string): string => pc.address === "" ? `/api/${sub}` : pc.address.startsWith("/pc/") ? `/api/machines/${pc.address.slice("/pc/".length)}/${sub}` : `${pc.address}/api/${sub}`;
const agentRuns = (a: AgentCatalogRow): boolean => a.state.installed === true && a.state.version_error !== "failed" && a.state.version_error !== "timeout";
const barePc = (id: string): string => id.replace(/^(?:account|shell-pc)-(?=[0-9a-f]{32}$)/, "");
/** What a PC says of the models of an agent; null where it has no list of them. */
type Probe = AgentModelsResponse | "not_installed" | "signed_out" | null;
/** A list holds for a while, and what somebody may just have mended not for long. That a PC did not answer is not kept at all. */
const REQ_MS = 15_000, AGAIN_MS = 5_000, PROBE_MS = 20_000, LIST_MS = 600_000, NONE_MS = 30_000, modelCache = new Map<string, { res: Probe; until: number }>();
const probed = (key: string): Probe | undefined => { const kept = modelCache.get(key); return kept && Date.now() < kept.until ? kept.res : undefined; };

const AgentRow = ({ id, name, label = name, note, wide, children }: { id: string; name: string; label?: string; note?: ReactNode; wide?: boolean; children: ReactNode }) => (
  <div className="flex min-w-0 flex-wrap items-center justify-between px-4 py-2.5 touch:py-3" style={{ columnGap: "1rem", rowGap: "0.5rem" }}>
    <div className={`flex min-w-0 flex-1 flex-col gap-0.5 ${wide ? "max-wide:basis-full" : ""}`}>
      <span className="flex items-center gap-2 text-sm font-medium text-strong"><Mark agent={{ id, name }} size={16} /><span className="min-w-0">{label}</span></span>
      {note && <span className="pl-6 text-xs text-dim">{note}</span>}
    </div>
    <div className={`flex items-center gap-2 ${wide ? "max-w-full flex-none justify-end max-wide:basis-full max-wide:flex-1" : "flex-none"}`}>{children}</div>
  </div>
);

function Confirm({ title, body, confirmLabel, cancelLabel, onConfirm, onClose }: { title: string; body: string; confirmLabel: string; cancelLabel: string; onConfirm: () => Promise<void> | void; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <Dialog.Portal><Dialog.Backdrop className="fixed inset-0 z-20 bg-scrim" /><Dialog.Viewport className="fixed inset-0 z-20 flex items-center justify-center p-3">
        <Dialog.Popup className="flex max-h-full w-110 max-w-full min-w-0 flex-col overflow-hidden rounded-lg border border-hair-strong bg-panel text-sm text-text shadow-menu outline-none">
          <header className="flex flex-none items-center justify-between border-b border-hair py-2 pr-2 pl-4"><Dialog.Title className="font-semibold text-strong">{title}</Dialog.Title><Dialog.Close className={`${TOOL} text-dim`} disabled={busy} aria-label={cancelLabel}><X size={18} aria-hidden="true" /></Dialog.Close></header>
          <div className="p-4"><p className="text-sm text-text">{body}</p></div>
          <footer className="flex flex-none items-center justify-end gap-2 border-t border-hair p-3">
            <button type="button" className={BTN} disabled={busy} onClick={onClose}>{cancelLabel}</button>
            <button type="button" className="inline-flex min-h-8.5 items-center justify-center rounded-md bg-primary px-3 text-sm font-medium text-on-primary disabled:opacity-50 touch:min-h-11" disabled={busy} onClick={() => { setBusy(true); void Promise.resolve(onConfirm()).finally(() => setBusy(false)); }}>{confirmLabel}</button>
          </footer>
        </Dialog.Popup>
      </Dialog.Viewport></Dialog.Portal>
    </Dialog.Root>
  );
}

function CopyCmd({ command, label, w }: { command: string; label: string; w: AgentsSettingsWords }) {
  const [copied, setCopied] = useState(false), timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return <span className="flex min-w-0 flex-wrap items-center gap-2">
    <code className="min-w-0 flex-1 rounded-sm bg-key px-2 py-1 font-mono text-xs text-strong wrap-anywhere select-all">{command}</code>
    <button type="button" className={BTN} aria-label={label} onClick={() => void copy(command).then((ok) => { if (!ok) return; setCopied(true); clearTimeout(timer.current); timer.current = setTimeout(() => setCopied(false), 1600); })}>{copied ? <Check size={13} className="text-done" aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}{copied ? w.copied : w.copy}</button>
  </span>;
}

function useCatalog(pc: PcView, watchOnly: boolean) {
  const [data, setData] = useState<{ addr: string; res: AgentCatalogResponse } | null>(null), [failed, setFailed] = useState(false), [checking, setChecking] = useState(false), [reads, setReads] = useState(0);
  useEffect(() => {
    if (pc.connection !== "live") return setChecking(false);
    const abort = new AbortController(); setFailed(false); setChecking(true);
    void fetch(`${apiPath(pc, "agent-catalog")}${reads > 0 && !watchOnly ? "?recheck=1" : ""}`, { signal: within(REQ_MS, abort.signal) })
      .then(async (r) => { if (!r.ok) throw new Error(String(r.status)); const res = await r.json() as AgentCatalogResponse; if (!abort.signal.aborted) setData({ addr: pc.address, res }); }).catch(() => { if (!abort.signal.aborted) setFailed(true); })
      .finally(() => { if (!abort.signal.aborted) setChecking(false); });
    return () => abort.abort();
  }, [pc.address, pc.connection, reads, watchOnly]);
  return { catalog: data?.addr === pc.address ? data.res : null, failed, checking, recheck: () => setReads((n) => n + 1) };
}

const IntegrationRow = ({ integration, label, w }: { integration: AgentIntegration; label: string; w: AgentsSettingsWords }) =>
  integration.state === "current" ? <Row icon={History} label={label} note={w.agents.installed}><Check size={16} className="text-done" aria-hidden="true" /></Row>
    : <Row icon={History} label={label} note={<>{integration.state === "outdated" ? w.agents.outdatedIntegration : w.agents.notInstalled}<br />{w.agents.integrationDesc}</>} wide><CopyCmd command={`herdr integration install ${integration.label}`} label={w.agents.copyFor(integration.label)} w={w} /></Row>;

function SkillsCard({ own, watchOnly, w }: { own: PcView; watchOnly: boolean; w: AgentsSettingsWords }) {
  const [status, setStatus] = useState<AgentSkillsResponse | null>(null), [error, setError] = useState<string | null>(null), [busy, setBusy] = useState(false);
  useEffect(() => {
    if (own.connection !== "live") return;
    const abort = new AbortController();
    void fetch(apiPath(own, "agent-skills"), { signal: within(REQ_MS, abort.signal) }).then(async (r) => { if (r.ok && !abort.signal.aborted) setStatus(await r.json() as AgentSkillsResponse); }).catch(() => {});
    return () => abort.abort();
  }, [own.address, own.connection]);
  const act = async (action: AgentSkillsChange["action"]): Promise<void> => {
    setBusy(true); setError(null);
    try {
      const r = await fetch(apiPath(own, "agent-skills"), { method: "POST", headers: { "content-type": "application/json" }, signal: within(REQ_MS), body: JSON.stringify({ action }) });
      if (!r.ok) { const e = await r.json().catch(() => null) as { error?: { message?: string } } | null; throw new Error(e?.error?.message ?? `HTTP ${r.status}`); }
      setStatus(await r.json() as AgentSkillsResponse);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  if (!status && !error) return null;
  const copies = status?.skills.flatMap((s) => s.copies) ?? [], missing = copies.some((c) => c.state === "missing"), ours = copies.some((c) => c.state === "installed");
  return <Card>
    <Row icon={BookOpen} label={w.agents.skills} note={<>{w.agents.skillsDesc}{status?.removed && <><br /><span className="text-notice">{w.agents.skillsRemoved}</span></>}</>} wide>
      {!watchOnly && status && <span className="flex flex-wrap gap-2">
        {(missing || status.outdated || status.removed) && <button type="button" className={BTN} disabled={busy} onClick={() => void act("install")}>{status.outdated && !status.removed ? w.agents.skillsUpdate(status.app_version) : w.agents.skillsInstall}</button>}
        {ours && <button type="button" className={BTN} disabled={busy} onClick={() => void act("remove")}>{w.agents.skillsRemove}</button>}
      </span>}
    </Row>
    {status?.skills.map((s) => {
      const vers = [...new Set(s.copies.flatMap((c) => c.state === "installed" ? [c.version ?? "?"] : []))], cust = s.copies.filter((c) => c.state === "customized");
      return <Row key={s.name} icon={BookOpen} label={s.name} note={<>{vers.length === 0 ? w.agents.notInstalled : w.agents.skillInstalled(vers.join(", "), status.app_version)}{cust.map((c) => <span key={c.path} className="block text-notice">{w.agents.skillCustomized(c.path)}</span>)}</>}><span /></Row>;
    })}
    {error && <p className="px-4 py-2.5 text-xs text-blocked" role="alert">{error}</p>}
  </Card>;
}

function AgentsPage({ pcs, own, watchOnly, on, otherSettings, w }: { pcs: readonly PcView[]; own: PcView; watchOnly: boolean; on: boolean; otherSettings: string; w: AgentsSettingsWords }) {
  const [pcAddr, setPcAddr] = useState(own.address), target = pcs.find((p) => p.address === pcAddr) ?? own, isLocal = target.address === own.address;
  const { catalog, failed, checking, recheck } = useCatalog(target, watchOnly);
  const [ints, setInts] = useState<{ addr: string; list: AgentIntegration[] } | null>(null), [intErr, setIntErr] = useState(false);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set()), [renew, setRenew] = useState<Limit | null>(null), signInMod = useSignIn(renew !== null);
  useEffect(() => {
    if (target.connection !== "live") return;
    const abort = new AbortController(); setIntErr(false);
    void fetch(apiPath(target, "integrations"), { signal: within(REQ_MS, abort.signal) })
      .then(async (r) => { if (!r.ok) throw new Error(String(r.status)); const d = await r.json() as { integrations: AgentIntegration[] }; if (!abort.signal.aborted) setInts({ addr: target.address, list: d.integrations }); }).catch(() => { if (!abort.signal.aborted) setIntErr(true); });
    return () => abort.abort();
  }, [target.address, target.connection]);
  const integrations = ints?.addr === target.address ? ints.list : [], installed = catalog?.agents.filter(agentRuns) ?? [], installable = catalog?.agents.filter((a) => a.state.installed === false && a.install !== null) ?? [];
  const intFor = (a: AgentCatalogRow): AgentIntegration | null => integrations.find((i) => i.target === a.id || a.detect.binaries.includes(i.command)) ?? null;
  const otherInts = integrations.filter((i) => !installed.some((a) => intFor(a)?.target === i.target) && (i.available || i.state !== "not_installed"));
  const limits = [...target.entities.values()].filter((e): e is Limit => e.kind === "limit"), usageOn = pending.has("showUsage") ? settings.usage : (pcOf(own)?.usage ?? settings.usage);
  const toggle = (id: string) => setOpen((cur) => { const next = new Set(cur); if (!next.delete(id)) next.add(id); return next; });
  return <>
    {pcs.length > 1 && <div role="group" aria-label={w.agents.pcPicker} className="flex flex-wrap gap-2">
      {pcs.filter((p) => !p.twin).map((p) => <button key={p.address} type="button" aria-pressed={p.address === target.address} onClick={() => setPcAddr(p.address)} className={`inline-flex min-h-8.5 items-center gap-1.5 rounded-md border px-3 text-xs touch:min-h-11 ${p.address === target.address ? "border-accent bg-accent-soft font-medium text-strong" : "border-line-strong bg-raised text-dim hover:bg-hover"}`}><Monitor size={14} aria-hidden="true" /><span>{p.name || w.runtime.thisPc}</span>{p.connection !== "live" && <span>· {w.offline}</span>}</button>)}
    </div>}
    {target.connection !== "live" && <p role="status" className="rounded-lg border border-hair bg-frame px-4 py-2.5 text-xs text-dim">{w.pcOffline(target.name || w.runtime.thisPc)}</p>}
    <div className="flex flex-wrap items-center justify-end gap-2">
      {!watchOnly && isLocal && <a className={BTN} {...settingsLink(on, "agents", "guide")}><Compass size={14} aria-hidden="true" />{w.agents.setupGuide}<ExternalLink size={12} aria-hidden="true" /></a>}
      <button type="button" className={BTN} aria-disabled={checking || target.connection !== "live" || undefined} aria-busy={checking || undefined} onClick={() => { if (!checking && target.connection === "live") recheck(); }}><RotateCw size={14} aria-hidden="true" />{checking ? w.agents.checking : w.agents.checkAgain}</button>
    </div>
    {catalog?.path_problem && <p role="status" className="rounded-lg border border-hair bg-frame px-4 py-2.5 text-xs text-dim">{w.agents.pathProblem}<br /><code className="font-mono wrap-anywhere">{catalog.path_problem}</code></p>}
    <Card title={pcs.length > 1 ? (target.name || w.agents.onThisPc) : w.agents.onThisPc}>
      {failed ? <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs text-blocked" role="alert"><span>{w.agents.catalogFailed}</span><button type="button" className={BTN} onClick={recheck}>{w.tryAgain}</button></div>
        : catalog === null ? <p className="px-4 py-3 text-xs text-dim" role="status">{w.loading}</p>
        : installed.length === 0 ? <p className="px-4 py-3 text-xs text-dim">{catalog.agents.length > 0 && catalog.agents.every((a) => a.state.installed === null) ? watchOnly ? w.agents.notLooked : w.agents.installsUnknown : w.agents.noneYet}</p>
        : installed.map((a) => {
          const isOpen = open.has(a.id), provider = isLocal ? a.sign_in?.provider ?? null : null, accs = provider && usageOn ? limits.filter((l) => l.agent === provider) : [];
          const probs = accs.filter((x) => x.problem !== null && x.problem !== "resting"), renewable = !watchOnly && isLocal ? accs.find((x) => x.problem === "signed_out" && x.renew) ?? null : null;
          const line = a.state.auth_mode === "gemini-api-key" ? w.agents.geminiKey : !provider || !usageOn ? null : accs.length === 0 ? w.agents.notSignedIn : probs.length > 0 ? (accs.length === 1 ? w.agents.needsAttention : w.agents.someNeedAttention(accs.length, probs.length)) : accs.length > 1 ? w.agents.signedInCount(accs.length) : accs[0]?.account ? w.agents.signedInAccount(accs[0].account) : w.agents.signedIn;
          const intg = intFor(a);
          return <div key={a.id} className="min-w-0">
            <div className="flex min-w-0 items-center gap-2 px-4 py-2.5">
              <button type="button" aria-expanded={isOpen} onClick={() => toggle(a.id)} className="flex min-h-8.5 min-w-0 flex-1 items-center gap-2.5 text-left touch:min-h-11">
                <Mark agent={{ id: a.id, name: a.name }} size={18} />
                <span className="flex min-w-0 flex-1 flex-col gap-0.5"><span className="flex flex-wrap items-baseline gap-2"><span className="text-sm font-medium text-strong">{a.name}</span>{a.state.version && <span className="text-xs text-dim tabular-nums">{a.state.version}</span>}</span>{line && <span className={`text-xs ${probs.length > 0 ? "text-blocked" : "text-dim"}`}>{line}</span>}</span>
                {isOpen ? <ChevronDown size={16} className="flex-none text-dim" aria-hidden="true" /> : <ChevronRight size={16} className="flex-none text-dim" aria-hidden="true" />}
              </button>
              {renewable && <button type="button" className={BTN} onClick={() => setRenew(renewable)}>{w.agents.signInAgain}</button>}
            </div>
            {isOpen && <div className="flex flex-col gap-2 border-t border-hair bg-well px-4 py-3 text-xs">
              {a.state.meets_min_version === false && a.min_version && <p className="text-notice">{w.agents.minVersion(a.min_version.version)}</p>}
              <div className="flex flex-wrap items-baseline justify-between gap-2"><span className="text-dim">{w.agents.executable}</span><code className="font-mono text-strong wrap-anywhere">{a.state.binary ?? "—"}</code></div>
              {intg ? <div className="rounded-md border border-hair bg-frame"><IntegrationRow integration={intg} label={w.agents.sessionResume} w={w} /></div> : ints?.addr === target.address && <p className="text-dim">{w.agents.noResume(a.name)}</p>}
              {a.state.auth_mode !== "gemini-api-key" && provider === null && a.sign_in && isLocal && <p className="text-dim">{a.sign_in.in_agent ? w.agents.inAgentSignIn(a.name, a.sign_in.in_agent) : w.agents.unreadableSignIn(a.name)}</p>}
            </div>}
          </div>;
        })}
    </Card>
    {intErr && <p className="px-4 text-xs text-blocked" role="alert">{w.agents.integrationsFailed}</p>}
    {otherInts.length > 0 && <details className="flex min-w-0 flex-col gap-2"><summary className="cursor-pointer px-4 py-1 text-xs font-semibold text-dim">{w.agents.otherIntegrations(otherInts.length)}</summary><Card>{otherInts.map((i) => <IntegrationRow key={i.target} integration={i} label={i.label} w={w} />)}</Card></details>}
    {isLocal ? <SkillsCard own={own} watchOnly={watchOnly} w={w} /> : <p className="px-4 text-xs text-dim">{w.agents.skillsLocalOnly(own.name || w.runtime.thisPc)}</p>}
    {!watchOnly && installable.length > 0 && <details className="flex min-w-0 flex-col gap-2"><summary className="cursor-pointer px-4 py-1 text-xs font-semibold text-dim">{w.agents.installAnother(installable.length)}</summary><Card>{installable.map((a) => <Row key={a.id} label={a.name} wide><CopyCmd command={a.install!.primary.command} label={w.agents.copyFor(a.name)} w={w} /></Row>)}<Row label={w.agents.installInOther}><a className={BTN} {...settingsLink(on, "agents", "install")}>{otherSettings}<ExternalLink size={13} aria-hidden="true" /></a></Row></Card></details>}
    {renew?.renew && signInMod && <signInMod.SignIn agent={renew.agent} account={renew.renew} done={() => void fetch(`${own.address}/v1/limits`, { cache: "no-store" })} close={() => setRenew(null)} />}
  </>;
}

function PermissionsPage({ own, watchOnly, w }: { own: PcView; watchOnly: boolean; w: AgentsSettingsWords }) {
  const { catalog, failed, recheck } = useCatalog(own, watchOnly), [confirming, setConfirming] = useState(false);
  const pcName = own.name || w.runtime.thisPc, disabled = watchOnly || own.connection !== "live";
  const rawClaude = sharedValue("claudeLaunchMode"), claudeVal = typeof rawClaude === "string" && rawClaude !== "" ? rawClaude : "default";
  const rawCodex = sharedValue("codexLaunchMode"), codexVal = typeof rawCodex === "string" && rawCodex !== "" ? rawCodex : "default";
  const rawPi = sharedValue("piApprovals"), piUnknown = rawPi !== undefined && typeof rawPi !== "boolean";
  const rawMap = sharedValue("agentPermissions"), savedMap: Record<string, unknown> = isRecord(rawMap) ? rawMap : {};
  const setMapEntry = (id: string, val: string): void => { const next = { ...savedMap }; if (val === "") delete next[id]; else next[id] = val; set("agentPermissions", next, own); };
  const skipAll = (): void => {
    set("claudeLaunchMode", "bypassPermissions", own); set("codexLaunchMode", "fullAccess", own); set("piApprovals", false, own);
    const next = { ...savedMap };
    for (const [id, perm] of Object.entries(AGENT_PERMISSIONS)) if (SUPPORTED_AGENT_KINDS.has(id)) next[id] = skipPermission(perm);
    set("agentPermissions", next, own);
  };
  const withUnknown = (opts: readonly { value: string; label: string }[], cur: string) => cur !== "" && !opts.some((o) => o.value === cur) ? [{ value: cur, label: cur }, ...opts] : opts;
  const knownIds = [...new Set([...(catalog?.agents.map((a) => a.id) ?? []), ...Object.keys(AGENT_PERMISSIONS)].filter((id) => SUPPORTED_AGENT_KINDS.has(id) && Object.hasOwn(AGENT_PERMISSIONS, id)))];
  const extraIds = Object.keys(savedMap).filter((id) => id !== "claude" && id !== "codex" && id !== "pi" && !knownIds.includes(id));
  // before the PC said what it has, there is only what this device kept, which may be otherwise
  if (own.connection === "live" && !isHeard("claudeLaunchMode")) return <p className="px-4 py-3 text-xs text-dim" role="status">{w.loading}</p>;
  const resetBtn = (onClick: () => void) => !disabled && <button type="button" className="text-xs text-dim hover:text-strong" onClick={onClick}>{w.reset}</button>;
  return <>
    <p className="px-4 text-xs text-dim">{w.scopeNewSessions(pcName)}</p>
    {own.connection !== "live" && <p role="status" className="rounded-lg border border-hair bg-frame px-4 py-2.5 text-xs text-dim">{w.pcOffline(pcName)}</p>}
    {!watchOnly && <div className="flex justify-end"><button type="button" className={BTN} disabled={disabled} onClick={() => setConfirming(true)}><ShieldOff size={14} aria-hidden="true" />{w.permissions.skipAll}…</button></div>}
    <Card>
      <AgentRow id="claude" name="Claude Code">{claudeVal !== "default" && resetBtn(() => set("claudeLaunchMode", "default", own))}<Choice label="Claude Code" value={claudeVal} disabled={disabled} options={withUnknown(CLAUDE_LAUNCH_MODES.map((m) => ({ value: m, label: w.permissions.claude[m] ?? m })), claudeVal)} onChange={(v) => set("claudeLaunchMode", v, own)} /></AgentRow>
      <AgentRow id="codex" name="Codex">{codexVal !== "default" && resetBtn(() => set("codexLaunchMode", "default", own))}<Choice label="Codex" value={codexVal} disabled={disabled} options={withUnknown(CODEX_LAUNCH_MODES.map((m) => ({ value: m, label: w.permissions.codex[m] ?? m })), codexVal)} onChange={(v) => set("codexLaunchMode", v, own)} /></AgentRow>
      <AgentRow id="pi" name="pi" label={`pi · ${w.permissions.runWithoutAsking}`} note={w.permissions.piDesc(pcName)} wide={piUnknown}>
        {rawPi === false && resetBtn(() => set("piApprovals", true, own))}
        {piUnknown ? <Choice label={`pi · ${w.permissions.runWithoutAsking}`} value={rawText(rawPi)} disabled={disabled} options={[{ value: rawText(rawPi), label: rawText(rawPi) }, { value: "true", label: w.permissions.agentDefault }, { value: "false", label: w.permissions.runWithoutAsking }]} onChange={(v) => set("piApprovals", v === "true", own)} />
          : <Toggle label={`pi · ${w.permissions.runWithoutAsking}`} checked={rawPi === false} disabled={disabled} onChange={(skip) => set("piApprovals", !skip, own)} />}
      </AgentRow>
      {knownIds.map((id) => {
        const perm = AGENT_PERMISSIONS[id]!, name = catalog?.agents.find((a) => a.id === id)?.name ?? agentDisplayName(id), raw = savedMap[id], val = raw === undefined ? "" : rawText(raw);
        if (perm.kind === "switch") {
          const unknownVal = val !== "" && val !== PERMISSION_ON, label = `${name} · ${w.permissions.runWithoutAsking}`;
          return <AgentRow key={id} id={id} name={name} label={label} wide={unknownVal}>
            {val !== "" && resetBtn(() => setMapEntry(id, ""))}
            {unknownVal ? <Choice label={label} value={val} disabled={disabled} options={[{ value: val, label: val }, { value: "", label: w.permissions.agentDefault }, { value: PERMISSION_ON, label: w.permissions.runWithoutAsking }]} onChange={(v) => setMapEntry(id, v)} />
              : <Toggle label={label} checked={val === PERMISSION_ON} disabled={disabled} onChange={(on) => setMapEntry(id, on ? PERMISSION_ON : "")} />}
          </AgentRow>;
        }
        return <AgentRow key={id} id={id} name={name}>{val !== "" && resetBtn(() => setMapEntry(id, ""))}<Choice label={name} value={val} disabled={disabled} options={withUnknown([{ value: "", label: w.permissions.agentDefault }, ...perm.modes.map((m) => ({ value: m, label: m }))], val)} onChange={(v) => setMapEntry(id, v)} /></AgentRow>;
      })}
      {extraIds.map((id) => {
        const val = rawText(savedMap[id]), name = agentDisplayName(id);
        return <AgentRow key={id} id={id} name={name}>{resetBtn(() => setMapEntry(id, ""))}<Choice label={name} value={val} disabled={disabled} options={[{ value: val, label: val }, { value: "", label: w.permissions.agentDefault }]} onChange={(v) => setMapEntry(id, v)} /></AgentRow>;
      })}
      {failed && <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-xs text-blocked" role="alert"><span>{w.agents.catalogFailed}</span><button type="button" className={BTN} onClick={recheck}>{w.tryAgain}</button></div>}
    </Card>
    {confirming && <Confirm title={w.permissions.skipAll} body={w.permissions.skipAllBody} confirmLabel={w.apply} cancelLabel={w.cancel} onConfirm={() => { skipAll(); setConfirming(false); }} onClose={() => setConfirming(false)} />}
  </>;
}

function ModelRow({ agent, name, own, watchOnly, disabled, rawModel, rawEffort, onSave, onReset, w }: { agent: string; name: string; own: PcView; watchOnly: boolean; disabled: boolean; rawModel: string; rawEffort: string; onSave: (patch: { model?: string; effort?: string }) => void; onReset: () => void; w: AgentsSettingsWords }) {
  const cap = modelCapability(agent), cacheKey = `${own.address}|${agent}`;
  const [probe, setProbe] = useState<Probe | undefined>(() => probed(cacheKey));
  const [editing, setEditing] = useState(false), [draft, setDraft] = useState(rawModel);
  useEffect(() => { setDraft(rawModel); }, [rawModel]);
  useEffect(() => {
    if (watchOnly || own.connection !== "live" || !cap.model) return;
    const known = probed(cacheKey);
    if (known !== undefined) return setProbe(known);
    const abort = new AbortController();
    void fetch(`${apiPath(own, "agents/models")}?agent=${encodeURIComponent(agent)}`, { signal: within(PROBE_MS, abort.signal) }).then(async (r) => {
      if (r.ok) return await r.json() as AgentModelsResponse;
      const code = ((await r.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code;
      return code === "agent_not_installed" ? "not_installed" as const : code === "agent_signed_out" ? "signed_out" as const : code === "no_model_list" ? null : undefined;
    }).catch(() => undefined).then((res) => {
      if (abort.signal.aborted) return;
      if (res !== undefined) modelCache.set(cacheKey, { res, until: Date.now() + (typeof res === "object" && res !== null ? LIST_MS : NONE_MS) });
      setProbe(res ?? null);
    });
    return () => abort.abort();
  }, [agent, cacheKey, cap.model, own.connection, watchOnly]);
  const listed = probe && typeof probe === "object" ? probe.models : [], aliases = (MODEL_ALIASES[agent] ?? []).filter((a) => !listed.some((m) => m.id === a)).map((a) => ({ id: a, label: a }));
  const modelChoices: readonly { id: string; label: string; efforts?: readonly { id: string; label: string }[] }[] = [...listed, ...aliases], selected = modelChoices.find((m) => m.id === rawModel);
  const rawLevels: readonly { id: string; label: string }[] = selected?.efforts?.length ? selected.efforts : probe && typeof probe === "object" && probe.efforts.length ? probe.efforts : cap.efforts.map((id) => ({ id, label: id }));
  const hasEffort = cap.efforts.length > 0 || rawEffort !== "", invalid = editing && draft.trim() !== "" && !MODEL_NAME.test(draft.trim());
  const effortOpts = [{ value: "", label: w.default }, ...(rawEffort !== "" && !rawLevels.some((e) => e.id === rawEffort) ? [{ value: rawEffort, label: rawLevels.length > 0 ? `${rawEffort} · ${w.models.unavailable}` : rawEffort }] : []), ...rawLevels.map((e) => ({ value: e.id, label: e.label || e.id }))];
  const modelOpts = [{ value: "", label: w.default }, ...(rawModel !== "" && !modelChoices.some((m) => m.id === rawModel) ? [{ value: rawModel, label: rawModel }] : []), ...modelChoices.map((m) => ({ value: m.id, label: m.label || m.id })), { value: "__custom__", label: w.custom }];
  const commit = (): void => { const clean = draft.trim(); if (clean !== "" && !MODEL_NAME.test(clean)) return; setEditing(false); if (clean !== rawModel) onSave({ model: clean }); };
  const note = invalid ? <span className="text-blocked" role="alert">{w.models.invalidModel}</span> : probe === "not_installed" ? w.models.notInstalled : probe === "signed_out" ? w.models.signedOut(name) : selected && selected.label && selected.label.toLowerCase() !== rawModel.toLowerCase() ? <span className="font-mono">{rawModel}</span> : undefined;
  return <AgentRow id={agent} name={name} note={note} wide>
    <div className="flex min-w-0 flex-wrap items-center justify-end gap-2 max-wide:w-full max-wide:flex-1">
      {(rawModel !== "" || rawEffort !== "") && !disabled && <button type="button" className="text-xs text-dim hover:text-strong" onClick={() => { setEditing(false); setDraft(""); onReset(); }}>{w.reset}</button>}
      {modelChoices.length > 0 && !editing
        ? <Choice label={`${name} · ${w.models.model}`} value={rawModel} disabled={disabled} stretch options={modelOpts} onChange={(v) => {
          if (v === "__custom__") { setDraft(rawModel); setEditing(true); return; }
          const nextM = listed.find((m) => m.id === v), dropEffort = rawEffort !== "" && cap.efforts.includes(rawEffort) && nextM?.efforts && !nextM.efforts.some((e) => e.id === rawEffort);
          onSave(dropEffort ? { model: v, effort: "" } : { model: v });
        }} />
        : <input className={`${INPUT} w-40 max-wide:flex-1`} value={draft} placeholder={w.default} aria-label={`${name} · ${w.models.model}`} aria-invalid={invalid || undefined} disabled={disabled} spellCheck={false} autoCapitalize="off" autoCorrect="off" onChange={(e) => { setEditing(true); setDraft(e.target.value); }} onBlur={commit} onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); commit(); } if (e.key === "Escape") { setEditing(false); setDraft(rawModel); } }} />}
      {hasEffort && <Choice label={`${name} · ${w.models.effort}`} value={rawEffort} disabled={disabled} stretch options={effortOpts} onChange={(v) => onSave({ effort: v })} />}
    </div>
  </AgentRow>;
}

function ModelsPage({ own, watchOnly, w }: { own: PcView; watchOnly: boolean; w: AgentsSettingsWords }) {
  const { catalog, failed, recheck } = useCatalog(own, watchOnly), pcName = own.name || w.runtime.thisPc, disabled = watchOnly || own.connection !== "live";
  const rawMap = sharedValue("agentModels"), savedMap: Record<string, unknown> = isRecord(rawMap) ? rawMap : {};
  const known = [...new Set(["claude", "codex", ...(catalog?.agents.map((a) => a.id) ?? []).filter((id) => SUPPORTED_AGENT_KINDS.has(id)), ...Object.keys(savedMap)])].filter((id) => id === "claude" || id === "codex" || modelCapability(id).model || Object.hasOwn(savedMap, id));
  const readPair = (id: string) => {
    if (id === "claude" || id === "codex") { const m = sharedValue(`${id}LaunchModel`), e = sharedValue(`${id}LaunchEffort`); return { model: typeof m === "string" ? m : "", effort: typeof e === "string" ? e : "" }; }
    const entry = savedMap[id]; return isRecord(entry) ? { model: typeof entry["model"] === "string" ? entry["model"] : "", effort: typeof entry["effort"] === "string" ? entry["effort"] : "" } : { model: "", effort: "" };
  };
  const savePair = (id: string, patch: { model?: string; effort?: string }): void => {
    if (id === "claude" || id === "codex") { if (patch.model !== undefined) set(`${id}LaunchModel`, patch.model, own); if (patch.effort !== undefined) set(`${id}LaunchEffort`, patch.effort, own); return; }
    // whatever else stands there is a newer Ovis's
    const next = { ...isRecord(savedMap[id]) ? savedMap[id] : {}, ...readPair(id), ...patch }, copyMap = { ...savedMap };
    if (Object.values(next).some((value) => value !== "")) copyMap[id] = next; else delete copyMap[id];
    set("agentModels", copyMap, own);
  };
  return <>
    <p className="px-4 text-xs text-dim">{w.scopeNewSessions(pcName)}</p>
    {own.connection !== "live" && <p role="status" className="rounded-lg border border-hair bg-frame px-4 py-2.5 text-xs text-dim">{w.pcOffline(pcName)}</p>}
    <Card>
      <div className="flex items-center justify-between px-4 py-2 text-xs font-medium text-dim" aria-hidden="true"><span>{w.models.agent}</span><span>{w.models.model} · {w.models.effort}</span></div>
      {known.map((id) => { const p = readPair(id); return <ModelRow key={id} agent={id} name={catalog?.agents.find((a) => a.id === id)?.name ?? agentDisplayName(id)} own={own} watchOnly={watchOnly} disabled={disabled} rawModel={p.model} rawEffort={p.effort} onSave={(patch) => savePair(id, patch)} onReset={() => savePair(id, { model: "", effort: "" })} w={w} />; })}
      {failed && <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-xs text-blocked" role="alert"><span>{w.agents.catalogFailed}</span><button type="button" className={BTN} onClick={recheck}>{w.tryAgain}</button></div>}
    </Card>
  </>;
}

function UsagePage({ pcs, own, watchOnly, on, otherSettings, w }: { pcs: readonly PcView[]; own: PcView; watchOnly: boolean; on: boolean; otherSettings: string; w: AgentsSettingsWords }) {
  const pcName = own.name || w.runtime.thisPc, disabled = watchOnly || own.connection !== "live";
  const usageOn = pending.has("showUsage") ? settings.usage : (sharedValue("showUsage") ?? pcOf(own)?.usage ?? settings.usage) === true;
  const count = sharedValue("usageCount") === "used" ? "used" : "left", glance = sharedValue("usageGlance") === "week" ? "week" : "session";
  const rawSort = sharedValue("usageSort"), sort = rawSort === "remaining" || rawSort === "used" ? rawSort : "manual";
  const rawSource = sharedValue("usageSource"), source = typeof rawSource === "string" ? (rawSource === "local" ? "" : rawSource) : ALL_USAGE_MACHINES;
  const remotes = pcs.filter((p) => p.id !== null && !p.twin), [statusline, setStatusline] = useState<StatuslineState | null>(null), [slBusy, setSlBusy] = useState(false), [slErr, setSlErr] = useState<string | null>(null);
  useEffect(() => {
    if (!usageOn || own.connection !== "live") return;
    const abort = new AbortController();
    void fetch(apiPath(own, "usage/statusline"), { signal: within(REQ_MS, abort.signal) }).then(async (r) => { if (r.ok && !abort.signal.aborted) setStatusline(await r.json() as StatuslineState); }).catch(() => {});
    return () => abort.abort();
  }, [own.address, own.connection, usageOn]);
  const toggleSl = async (enabled: boolean): Promise<void> => {
    setSlBusy(true); setSlErr(null);
    try {
      const r = await fetch(apiPath(own, "usage/statusline"), { method: "POST", headers: { "content-type": "application/json" }, signal: within(REQ_MS), body: JSON.stringify({ enabled }) });
      if (!r.ok) { const e = await r.json().catch(() => null) as { error?: { message?: string } } | null; throw new Error(e?.error?.message ?? `HTTP ${r.status}`); }
      setStatusline(await r.json() as StatuslineState);
    } catch (e) { setSlErr(e instanceof Error ? e.message : String(e)); } finally { setSlBusy(false); }
  };
  const matched = remotes.find((p) => barePc(p.id!) === barePc(source) || (p.server && barePc(p.server) === barePc(source)));
  const selectedSource = source === ALL_USAGE_MACHINES ? (remotes.length > 0 ? ALL_USAGE_MACHINES : "") : source === "" ? "" : matched?.id ?? source;
  const unknownSource = selectedSource !== "" && selectedSource !== ALL_USAGE_MACHINES && !remotes.some((p) => p.id === selectedSource);
  const sourceOpts = [...(remotes.length > 0 ? [{ value: ALL_USAGE_MACHINES, label: w.usage.allPcs }] : []), { value: "", label: `${w.usage.thisPc} (${pcName})` }, ...remotes.map((p) => ({ value: p.id!, label: p.connection === "live" ? (p.name || p.id!) : `${p.name || p.id!} · ${w.offline}` })), ...(unknownSource ? [{ value: selectedSource, label: `${selectedSource} · ${w.offline}` }] : [])];
  return <>
    <p className="px-4 text-xs text-dim">{w.scopeAllDevices(pcName)}</p>
    <Card>
      <Row icon={Gauge} label={w.usage.planLimits} note={w.usage.planLimitsDesc} wide><Segmented label={w.usage.planLimits} value={usageOn ? count : "off"} disabled={disabled} onChange={(v) => { if (v === "off") set("showUsage", false, own); else { if (!usageOn) set("showUsage", true, own); set("usageCount", v, own); } }} options={[{ value: "off", label: w.off }, { value: "used", label: w.usage.used }, { value: "left", label: w.usage.remaining }]} /></Row>
      {usageOn && <>
        {(remotes.length > 0 || unknownSource) && <Row icon={Monitor} label={w.usage.readFrom} note={w.usage.readFromDesc} wide><Choice label={w.usage.readFrom} value={selectedSource} disabled={disabled} stretch options={sourceOpts} onChange={(v) => set("usageSource", v, own)} /></Row>}
        <Row icon={CalendarClock} label={w.usage.limitShown} note={w.usage.limitShownDesc} wide><Segmented label={w.usage.limitShown} value={glance} disabled={disabled} onChange={(v) => set("usageGlance", v, own)} options={[{ value: "week", label: w.usage.weekly }, { value: "session", label: w.usage.session }]} /></Row>
        <Row icon={ArrowUpDown} label={w.usage.sortAccounts} note={w.usage.sortAccountsDesc} wide><Segmented label={w.usage.sortAccounts} value={sort} disabled={disabled} onChange={(v) => set("usageSort", v, own)} options={[{ value: "manual", label: w.usage.savedOrder }, { value: "remaining", label: w.usage.mostLeft }, { value: "used", label: w.usage.mostUsed }]} /></Row>
        {statusline?.supported && <SwitchRow icon={SquareTerminal} label={w.usage.statusline} note={w.usage.statuslineDesc} checked={statusline.installed} disabled={disabled || slBusy} onChange={(v) => void toggleSl(v)} />}
        {slErr && <p className="px-4 py-2.5 text-xs text-blocked" role="alert">{slErr}</p>}
      </>}
    </Card>
    {usageOn && <p className="px-4 text-xs text-dim">{w.usage.metersNote}</p>}
    <Card><Row icon={Users} label={w.usage.otherAccounts} note={w.usage.otherAccountsDesc}><a className={BTN} {...settingsLink(on, "usage", "other-accounts")}>{otherSettings}<ExternalLink size={13} aria-hidden="true" /></a></Row></Card>
  </>;
}

function RuntimePage({ pcs, own, watchOnly, on, otherSettings, w }: { pcs: readonly PcView[]; own: PcView; watchOnly: boolean; on: boolean; otherSettings: string; w: AgentsSettingsWords }) {
  const pc = pcOf(own), pcName = own.name || w.runtime.thisPc, disabled = watchOnly || own.connection !== "live";
  const [health, setHealth] = useState<RuntimeHealth | null>(null), [confirming, setConfirming] = useState<RuntimeName | null>(null), [restarting, setRestarting] = useState<RuntimeName | null>(null), [switchErr, setSwitchErr] = useState<string | null>(null);
  useEffect(() => {
    if (own.connection !== "live") return;
    const abort = new AbortController();
    let again: ReturnType<typeof setTimeout> | undefined;
    const read = async (): Promise<void> => {
      try {
        const r = await fetch(apiPath(own, "health"), { signal: within(REQ_MS, abort.signal) }), said = r.ok ? await r.json() as RuntimeHealth : null;
        if (abort.signal.aborted) return;
        // it is read again only once the PC was away: it is back, on that runtime or on the one it fell back to
        if (said) { setHealth(said); return setRestarting(null); }
      } catch { /* once more, as below */ }
      if (!abort.signal.aborted) again = setTimeout(() => void read(), AGAIN_MS);
    };
    void read();
    return () => { abort.abort(); clearTimeout(again); };
  }, [own.address, own.connection]);
  const facts = health?.herdr_runtime ?? null, core = health?.herdr_core ?? null, served: RuntimeName = facts?.serving ?? (health?.runtime ?? (pc?.runtime === "herdr-core" ? "herdr-core" : "herdr"));
  const onCore = served === "herdr-core", target = !watchOnly ? facts?.switch_to ?? null : null, coreVer = core?.version ?? (onCore ? health?.herdr?.version ?? pc?.version ?? null : null), tuiVer = !onCore ? health?.herdr?.version ?? pc?.version ?? null : null;
  const hint = !onCore && coreVer !== null && !supportedHcVersion(coreVer) ? w.runtime.outdatedCore(MIN_HC_VERSION) : facts?.fallback === "no_herdr_core" ? w.runtime.fallbackNoCore : facts?.fallback === "herdr_core_failed" ? w.runtime.fallbackFailed : facts?.locked === "env" ? w.runtime.lockedEnv : null;
  const doSwitch = async (to: RuntimeName): Promise<void> => {
    setSwitchErr(null);
    try {
      const r = await fetch(apiPath(own, "runtime"), { method: "POST", headers: { "content-type": "application/json", [UPDATE_HEADER]: "1" }, signal: within(REQ_MS), body: JSON.stringify({ runtime: to }) });
      if (r.ok) setRestarting(to); else { const e = await r.json().catch(() => null) as { error?: { message?: string } } | null; setSwitchErr(e?.error?.message ?? `HTTP ${r.status}`); }
    } catch { setSwitchErr(t.maybeDone); }
    setConfirming(null);
  };
  const others = pcs.filter((p) => p.address !== own.address && !p.twin);
  return <>
    {own.connection !== "live" && <p role="status" className="rounded-lg border border-hair bg-frame px-4 py-2.5 text-xs text-dim">{w.pcOffline(pcName)}</p>}
    <Card title={`${w.runtime.thisPc} · ${pcName}`}>
      {restarting ? <p className="px-4 py-3 text-xs text-dim" role="status">{restarting === "herdr-core" ? w.runtime.restartingCore : w.runtime.restartingTui}</p> : <>
        {(["herdr-core", "herdr"] as const).map((rt) => {
          const parts = [rt === facts?.default_runtime ? w.default : null, rt === served ? w.runtime.inUse : null, rt === "herdr-core" ? coreVer : tuiVer].filter(Boolean).join(" · ");
          const tuiOff = rt === "herdr" && !onCore && facts?.tui.running === false;
          return <Row key={rt} icon={rt === "herdr-core" ? Box : SquareTerminal} label={rt === "herdr" ? "herdr TUI" : rt} note={<>{rt === "herdr-core" ? w.runtime.coreDesc : w.runtime.tuiDesc}{tuiOff && <span className="block text-notice">{w.runtime.tuiNotRunning}</span>}</>}>
            {parts && <span className="text-xs text-dim tabular-nums">{parts}</span>}{rt === target && <button type="button" className={BTN} disabled={disabled} onClick={() => setConfirming(rt)}>{w.runtime.useThis}</button>}
          </Row>;
        })}
        {onCore && health?.herdr?.restore_screen && <SwitchRow icon={History} label={w.runtime.keepLastScreen} note={w.runtime.keepLastScreenDesc} checked={sharedValue("restoreLostScreen") === true} disabled={disabled} onChange={(v) => set("restoreLostScreen", v, own)} />}
        {onCore && core?.login_env_missing && <p className="px-4 py-2.5 text-xs text-dim">{w.runtime.loginEnvMissing}</p>}
        {hint && <p className="px-4 py-2.5 text-xs text-dim">{hint}</p>}
        {!onCore && !watchOnly && <Row icon={Box} label={w.runtime.moveWizard} note={w.runtime.moveWizardDesc}><a className={BTN} {...settingsLink(on, "runtime")}>{otherSettings}<ExternalLink size={13} aria-hidden="true" /></a></Row>}
        {switchErr && <p className="px-4 py-2.5 text-xs text-blocked" role="alert">{switchErr}</p>}
      </>}
    </Card>
    {others.length > 0 && <Card title={w.runtime.otherPcs}>{others.map((p) => { const info = pcOf(p); return <Row key={p.address} icon={Monitor} label={p.name || p.address}><span className="text-xs text-dim tabular-nums">{p.connection !== "live" ? w.offline : [info?.runtime, info?.version].filter(Boolean).join(" ") || "—"}</span></Row>; })}</Card>}
    {confirming && <Confirm title={confirming === "herdr-core" ? w.runtime.switchToCoreTitle : w.runtime.switchToTuiTitle} body={`${confirming === "herdr-core" ? w.runtime.switchToCoreBody : w.runtime.switchToTuiBody}${confirming === "herdr" && facts?.tui.running === false ? ` ${w.runtime.switchTuiOff}` : ""}`} confirmLabel={w.runtime.switchAndRestart} cancelLabel={w.cancel} onConfirm={() => doSwitch(confirming)} onClose={() => setConfirming(null)} />}
  </>;
}

function ExperimentalPage({ own, watchOnly, w }: { own: PcView; watchOnly: boolean; w: AgentsSettingsWords }) {
  const pcName = own.name || w.runtime.thisPc, disabled = watchOnly || own.connection !== "live";
  return <>
    <p className="px-4 text-xs text-dim">{w.scopeAllDevices(pcName)}</p>
    {own.connection !== "live" && <p role="status" className="rounded-lg border border-hair bg-frame px-4 py-2.5 text-xs text-dim">{w.pcOffline(pcName)}</p>}
    <Card><SwitchRow icon={Lock} label={w.experimental.agentLocks} note={w.experimental.agentLocksDesc} checked={sharedValue("agentLocks") === true} disabled={disabled} onChange={(v) => set("agentLocks", v, own)} /></Card>
    <Card title={w.experimental.agentsHeading}>
      <SwitchRow icon={Bot} label={w.experimental.opencodeParentEnds} note={w.experimental.opencodeParentEndsDesc} checked={sharedValue("opencodeParentEnds") === true} disabled={disabled} onChange={(v) => set("opencodeParentEnds", v, own)} />
      <SwitchRow icon={MessageSquare} label={w.experimental.ompHeldFiles} note={w.experimental.ompHeldFilesDesc} checked={sharedValue("ompHeldFiles") === true} disabled={disabled} onChange={(v) => set("ompHeldFiles", v, own)} />
    </Card>
  </>;
}

export function AgentSettingsPages({ page, pcs, own, watchOnly, on, otherSettings }: { page: AgentSettingsPageId; pcs: readonly PcView[]; own: PcView; watchOnly: boolean; on: boolean; otherSettings: string }) {
  const w = useWords();
  if (!w) return <p className="px-4 py-3 text-xs text-dim" role="status">…</p>;
  if (page === "agents") return <AgentsPage pcs={pcs} own={own} watchOnly={watchOnly} on={on} otherSettings={otherSettings} w={w} />;
  if (page === "permissions") return <PermissionsPage own={own} watchOnly={watchOnly} w={w} />;
  if (page === "models") return <ModelsPage own={own} watchOnly={watchOnly} w={w} />;
  if (page === "usage") return <UsagePage pcs={pcs} own={own} watchOnly={watchOnly} on={on} otherSettings={otherSettings} w={w} />;
  if (page === "runtime") return <RuntimePage pcs={pcs} own={own} watchOnly={watchOnly} on={on} otherSettings={otherSettings} w={w} />;
  return <ExperimentalPage own={own} watchOnly={watchOnly} w={w} />;
}

