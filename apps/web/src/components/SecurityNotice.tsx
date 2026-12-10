import { useEffect, useState } from "react";
import { X } from "lucide-react";

import { useTransportSecurity } from "../lib/headerConnection.ts";
import { useT } from "../lib/i18n.ts";
import { otherPcServer, useOtherPcSecurity } from "../lib/relay/otherPcs.ts";

import "./LanExposureNotice.css";

/**
 * The relay carrier of the PC shown (`machineId`: this page's own, or another PC of the sidebar) runs a weaker suite than
 * this device had with that PC (DESIGN 2.3, "What the user sees"): `pc_older`, the PC runs older Ovis, on every connection
 * until it is updated; `pc_suite_off`, its owner turned the stronger suite off, once: drawn, it is `presented`, and only
 * then does the kept best suite drop. Dismissed, it stays away for this carrier alone.
 */
export function SecurityNotice({ machineId, pc }: { readonly machineId: string; readonly pc: string | undefined }) {
  const t = useT();
  const other = otherPcServer(machineId) !== null;
  const own = useTransportSecurity();
  const others = useOtherPcSecurity(other ? machineId : null);
  const security = other ? others : own;
  const [dismissed, setDismissed] = useState<typeof security>(undefined);
  const notice = dismissed === security ? undefined : security?.notice;
  useEffect(() => { if (notice !== undefined) void security?.presented?.(); }, [notice, security]);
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
