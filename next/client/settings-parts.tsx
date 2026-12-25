import { Switch } from "@base-ui/react/switch";
import type { LucideIcon } from "lucide-react";
import { type ReactNode, useMemo } from "react";
import qrcode from "qrcode-generator";
import type { PcView } from "./pc.ts";
import { isReached } from "./way.ts";

export const CARD = "overflow-hidden rounded-lg border border-hair bg-frame divide-y divide-hair";
export const BTN = "inline-flex min-h-8.5 items-center justify-center gap-1.5 rounded-md border border-line-strong bg-raised px-3 text-sm text-strong hover:bg-hover disabled:opacity-50 touch:min-h-11";
export const BTN_PRIMARY = "inline-flex min-h-8.5 items-center justify-center gap-1.5 rounded-md bg-primary px-3 text-sm font-medium text-on-primary hover:opacity-90 disabled:opacity-50 touch:min-h-11";
export const BTN_DANGER = "inline-flex min-h-8.5 items-center justify-center gap-1.5 rounded-md border border-blocked/40 bg-blocked-soft px-3 text-sm font-medium text-blocked hover:opacity-90 disabled:opacity-50 touch:min-h-11";
export const INPUT = "h-8.5 min-w-0 rounded-md border border-line-strong bg-input px-2.5 text-sm text-strong outline-none focus:border-accent disabled:opacity-50 touch:h-11 touch:text-field";

export const Card = ({ title, note, children }: { title?: string | undefined; note?: ReactNode; children: ReactNode }) => (
  <section className="flex min-w-0 flex-col gap-2">
    {title && <h2 className="px-4 text-xs font-semibold text-dim">{title}</h2>}
    <div className={CARD}>{children}</div>
    {note && <p className="px-4 text-xs text-dim">{note}</p>}
  </section>
);

export const Row = ({ icon: Icon, label, note, wide, children }: { icon?: LucideIcon | undefined; label: ReactNode; note?: ReactNode; wide?: boolean | undefined; children?: ReactNode }) => (
  <div className="flex min-w-0 flex-wrap items-center justify-between px-4 py-2.5 touch:py-3" style={{ columnGap: "1rem", rowGap: "0.5rem" }}>
    <div className={`flex min-w-0 flex-col gap-0.5 ${wide ? "flex-none" : "flex-1"}`}>
      <span className="flex min-w-0 items-center gap-2 text-sm font-medium text-strong">{Icon && <Icon size={16} className="flex-none text-dim" aria-hidden="true" />}<span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 wrap-anywhere">{label}</span></span>
      {note && <span className={`text-xs text-dim wrap-anywhere ${Icon ? "pl-6" : ""}`}>{note}</span>}
    </div>
    {children !== undefined && children !== null && <div className={`flex flex-wrap items-center gap-2 ${wide ? "min-w-0 flex-1 justify-end max-wide:basis-full" : "flex-none"}`}>{children}</div>}
  </div>
);

export const Toggle = ({ label, checked, disabled = false, onChange }: { label: string; checked: boolean; disabled?: boolean | undefined; onChange: (on: boolean) => void }) => (
  <Switch.Root nativeButton render={<button type="button" />} aria-label={label} checked={checked} disabled={disabled} onCheckedChange={onChange}
    className={`relative inline-flex h-5 w-9 flex-none items-center rounded-full border p-0.5 disabled:opacity-50 ${checked ? "border-accent bg-accent" : "border-line-strong bg-input"}`}>
    <Switch.Thumb className={`block size-3.5 rounded-full transition-transform ${checked ? "bg-on-primary" : "bg-dim"}`} style={{ transform: checked ? "translateX(1rem)" : undefined }} />
  </Switch.Root>
);

export const Badge = ({ tone = "neutral", children }: { tone?: "neutral" | "accent" | "done" | "warn" | undefined; children: ReactNode }) => (
  <span className={`inline-flex items-center rounded-sm px-1.5 py-0.5 text-2xs font-medium ${tone === "accent" ? "bg-accent-soft text-accent" : tone === "done" ? "bg-done-soft text-done" : tone === "warn" ? "bg-notice-soft text-notice" : "bg-raised text-dim"}`}>{children}</span>
);

export const AlertBox = ({ message, retryLabel, disabled, onRetry }: { message: string; retryLabel?: string | undefined; disabled?: boolean | undefined; onRetry?: (() => void) | undefined }) => (
  <div role="alert" className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-xs">
    <p className="min-w-0 flex-1 text-blocked wrap-anywhere">{message}</p>
    {onRetry && retryLabel && <button type="button" className={BTN} disabled={disabled} onClick={onRetry}>{retryLabel}</button>}
  </div>
);

/** Inline SVG QR code: always dark modules on white so phone cameras scan reliably in dark mode. */
export function QrSvg({ value, label, size = 148 }: { value: string; label: string; size?: number | undefined }) {
  const { path, cells } = useMemo(() => {
    const qr = qrcode(0, "M"); qr.addData(value); qr.make();
    const n = qr.getModuleCount(); let d = "";
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + 4} ${r + 4}h1v1h-1z`;
    return { path: d, cells: n + 8 };
  }, [value]);
  return <svg className="block flex-none rounded-md" viewBox={`0 0 ${cells} ${cells}`} width={size} height={size} role="img" aria-label={label} shapeRendering="crispEdges"><rect width={cells} height={cells} fill="#ffffff" /><path d={path} fill="#000000" /></svg>;
}

/** Resolves a host /api/ endpoint for this PC, a directly reached PC, or a remote PC proxied via /api/machines/:id/. */
export const pcApi = (pc: Pick<PcView, "id" | "address">, sub: string): string => pc.id === null || isReached(pc.address) ? `${pc.address}/api/${sub}` : `/api/machines/${encodeURIComponent(pc.id)}/${sub}`;

export function formatBytes(bytes: number): string {
  const n = Math.max(0, bytes);
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 ** 2) return `${Math.max(1, Math.round(n / 1024))} KB`;
  if (n < 1024 ** 3) { const mb = n / 1024 ** 2; return `${mb < 10 ? Math.round(mb * 10) / 10 : Math.round(mb)} MB`; }
  const gb = n / 1024 ** 3; return `${gb < 10 ? Math.round(gb * 10) / 10 : Math.round(gb)} GB`;
}

export function formatCountdown(expiresAt: string, now: number): string | null {
  const ms = Date.parse(expiresAt) - now;
  return !Number.isFinite(ms) || ms <= 0 ? null : `${Math.floor(ms / 60_000)}:${String(Math.floor((ms % 60_000) / 1000)).padStart(2, "0")}`;
}

export async function readError(res: Response, fallback: string): Promise<{ code: string | null; message: string }> {
  try {
    const body = await res.json() as { error?: { code?: unknown; message?: unknown; reason?: unknown } };
    const code = typeof body?.error?.code === "string" ? body.error.code : null;
    const message = typeof body?.error?.reason === "string" && body.error.reason ? body.error.reason : typeof body?.error?.message === "string" && body.error.message ? body.error.message : fallback;
    return { code, message };
  } catch { return { code: null, message: fallback }; }
}
