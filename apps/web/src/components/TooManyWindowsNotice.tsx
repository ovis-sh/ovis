import { useUnreached } from "../lib/headerConnection.ts";
import { useT } from "../lib/i18n.ts";
import { getTransport } from "../lib/transport.ts";
import { Button } from "./ui/Button.tsx";

import "./UpdateControls.css";

/** Newer windows of this device took this one's place at the PC (relay/pcPlace.ts): it connects again only at a press. */
export function TooManyWindowsNotice({ pc }: { readonly pc: string | undefined }) {
  const t = useT();
  if (useUnreached() !== "places") return null;
  return (
    <div className="update-notice" role="alert" data-testid="too-many-windows-notice">
      <span>{t("Too many windows on this device have {name} open, so this one is paused.", { name: pc ?? t("this PC") })}</span>
      <div className="notice-actions">
        <Button variant="primary" onClick={() => getTransport().reconnectNow?.()}>{t("Use this window")}</Button>
      </div>
    </div>
  );
}
