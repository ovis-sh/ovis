import { useEffect, useMemo, useState } from "react";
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
 * on a visible page, for the very carrier that named it (Transport.acknowledgeNotice; a row's, its server). A notice of
 * a PC not shown, or drawn on a hidden page, stays owed. Dismissed, it stays away for this carrier alone.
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
  // after the banner of this very notice was committed: drawn is not yet seen, so a page in the background waits to be shown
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
    const seen = (): void => {
      if (document.visibilityState !== "visible") return;
      stop();
      acknowledge();
    };
    const stop = (): void => document.removeEventListener("visibilitychange", seen);
    document.addEventListener("visibilitychange", seen);
    seen();
    return stop;
  }, [notice, security, rowId, fromRow, other, machineId]);
  if (notice === undefined) return null;
  const name = pc ?? t("this PC");
  const text = notice === "pc_older"
    ? t("Security downgraded. Update Ovis on {name}.", { name })
    : t("Security downgraded: {name} turned its stronger encryption off.", { name });
  return (
    <div className="update-notice" role="alert" data-testid="security-notice" data-security-notice={notice}>
      <span>{text}</span>
      <div className="lan-exposure-actions">
        <button type="button" className="icon-button update-notice-dismiss" aria-label={t("Dismiss")} title={t("Dismiss")} onClick={() => setDismissed(security)}><X /></button>
      </div>
    </div>
  );
}
