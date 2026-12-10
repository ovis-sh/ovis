import { useState } from "react";
import { X } from "lucide-react";

import { useTransportSecurity } from "../lib/headerConnection.ts";
import { useT } from "../lib/i18n.ts";

import "./LanExposureNotice.css";

/**
 * The relay carrier up now runs a weaker suite than this device had with the PC (DESIGN 2.3, "What the user sees"):
 * `pc_older`, the PC runs older Ovis, on every connection until it is updated; `pc_suite_off`, its owner turned the
 * stronger suite off, once, as the channel lowered what it keeps. Dismissed, it stays away for this carrier alone.
 */
export function SecurityNotice({ pc }: { readonly pc: string | undefined }) {
  const t = useT();
  const security = useTransportSecurity();
  const [dismissed, setDismissed] = useState<typeof security>(undefined);
  if (security?.notice === undefined || dismissed === security) return null;
  const name = pc ?? t("this PC");
  const text = security.notice === "pc_older"
    ? t("Security downgraded. Update Ovis on {name}.", { name })
    : t("Security downgraded: {name} turned its stronger encryption off.", { name });
  return (
    <div className="update-notice" role="alert" data-testid="security-notice" data-security-notice={security.notice}>
      <span>{text}</span>
      <div className="lan-exposure-actions">
        <button type="button" className="icon-button update-notice-dismiss" aria-label={t("Dismiss")} title={t("Dismiss")} onClick={() => setDismissed(security)}><X /></button>
      </div>
    </div>
  );
}
