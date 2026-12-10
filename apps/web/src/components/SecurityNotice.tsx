import { useEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";

import type { Machine } from "../../../../packages/protocol/machines.ts";
import { apiFetch } from "../lib/api-request-id.ts";
import { useTransportSecurity } from "../lib/headerConnection.ts";
import { useT } from "../lib/i18n.ts";
import { currentOtherPcs, otherPcServer, useOtherPcSecurity } from "../lib/relay/otherPcs.ts";
import { getTransport } from "../lib/transport.ts";

import "./LanExposureNotice.css";

/** This device showed relay PC `machineId`'s one-time notice (Machine.security_notice): that PC's server no longer owes it. */
async function noticeSeen(machineId: string): Promise<void> {
  const response = await apiFetch(`/api/machines/${encodeURIComponent(machineId)}/security-notice-seen`, { method: "POST", headers: { "x-herdr-machine": "1" } });
  if (!response.ok) throw new Error(`The PC did not take the notice as seen (${response.status})`);
}

/**
 * The relay carrier of the PC shown runs a weaker suite than this device had with that PC (DESIGN 2.3, "What the user
 * sees"): this page's own PC, another PC of the hosted sidebar (its own session), or a relay PC this server opens for the
 * desktop window (its roster row, Machine.security_notice). `pc_older`, the PC runs older Ovis, on every connection until
 * it is updated; `pc_suite_off`, its owner turned the stronger suite off, once: only this banner uses it up, once it drew it
 * where the person sees it, for the very carrier that named it (Transport.acknowledgeNotice; a row's, its server). A notice
 * of a PC not shown, drawn on a hidden page, or under a modal (the workspace drawer makes the pane column inert) stays
 * owed until that changes. Dismissed, it stays away for this carrier alone.
 */
export function SecurityNotice({ machineId, pc, row }: { readonly machineId: string; readonly pc: string | undefined; readonly row?: Pick<Machine, "id" | "security_notice"> | undefined }) {
  const t = useT();
  const other = otherPcServer(machineId) !== null;
  const own = useTransportSecurity();
  const others = useOtherPcSecurity(other ? machineId : null);
  const rowId = row?.id, rowNotice = row?.security_notice;
  const fromRow = useMemo(() => rowNotice === undefined ? undefined : { notice: rowNotice }, [rowId, rowNotice]);
  const security = fromRow ?? (other ? others : own);
  const [dismissed, setDismissed] = useState<typeof security>(undefined);
  const notice = dismissed === security ? undefined : security?.notice;
  const banner = useRef<HTMLDivElement>(null);
  // after the banner of this very notice was committed: drawn is not yet seen. A page in the background waits to be shown,
  // and a banner under a modal (an inert or aria-hidden part of the page) waits for the modal to go
  useEffect(() => {
    if (notice !== "pc_suite_off") return;
    const acknowledge = (): void => {
      if (rowId !== undefined && fromRow !== undefined) {
        void noticeSeen(rowId).catch((error: unknown) => { console.warn("Ovis: the PC did not take the downgrade notice as seen; it names it again", error); });
        return;
      }
      const owner = other ? currentOtherPcs()?.transportOf(machineId) : getTransport();
      owner?.acknowledgeNotice?.(security as NonNullable<typeof own>);
    };
    const presented = (): boolean => document.visibilityState === "visible" && banner.current !== null
      && banner.current.closest('[inert], [aria-hidden="true"]') === null;
    const seen = (): void => {
      if (!presented()) return;
      stop();
      acknowledge();
    };
    // the banner's own window: a modal's attributes change in its document
    const Observer = banner.current?.ownerDocument.defaultView?.MutationObserver;
    const covers = Observer === undefined ? undefined : new Observer(seen);
    const stop = (): void => { document.removeEventListener("visibilitychange", seen); covers?.disconnect(); };
    document.addEventListener("visibilitychange", seen);
    covers?.observe(document.body, { attributes: true, subtree: true, attributeFilter: ["inert", "aria-hidden"] });
    seen();
    return stop;
  }, [notice, security, rowId, fromRow, other, machineId]);
  if (notice === undefined) return null;
  const name = pc ?? t("this PC");
  const text = notice === "pc_older"
    ? t("Security downgraded. Update Ovis on {name}.", { name })
    : t("Security downgraded: {name} turned its stronger encryption off.", { name });
  return (
    <div ref={banner} className="update-notice" role="alert" data-testid="security-notice" data-security-notice={notice}>
      <span>{text}</span>
      <div className="lan-exposure-actions">
        <button type="button" className="icon-button update-notice-dismiss" aria-label={t("Dismiss")} title={t("Dismiss")} onClick={() => setDismissed(security)}><X /></button>
      </div>
    </div>
  );
}
