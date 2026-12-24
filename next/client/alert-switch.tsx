import { Bell, BellRing } from "lucide-react";
import { useEffect, useState } from "react";
import { alertsOn, canAlert, turnOff, turnOn } from "./alerts.ts";
import { TOOL } from "./parts.tsx";
import { t } from "./words.ts";

/** The alerts of this device: whether they are on, what turns them on or off, and what is to be said of that for a moment. */
export function useAlerts() {
  const [on, setOn] = useState(alertsOn), [said, setSaid] = useState("");
  useEffect(() => { const timer = setTimeout(() => setSaid(""), 4_000); return () => clearTimeout(timer); }, [said]);
  // another window turned them on or off, perhaps one of the old client
  useEffect(() => { const heard = (): void => setOn(alertsOn()); window.addEventListener("storage", heard); return () => window.removeEventListener("storage", heard); }, []);
  const turn = async (): Promise<void> => {
    try {
      const now = on ? (await turnOff(), false) : await turnOn();
      setOn(now);
      setSaid(now ? t.alertsOn : on ? t.alertsOff : t.alertsBlocked);
    } catch (error) { console.warn(error); setSaid(t.alertsFailed); }
  };
  return { can: canAlert(), icon: on ? BellRing : Bell, on, turn: () => void turn(), said };
}

export const AlertButton = ({ can, icon: Icon, on, turn }: ReturnType<typeof useAlerts>) => can && <button type="button" className={TOOL} aria-label={t.alerts} title={t.alerts} aria-pressed={on} onClick={turn}><Icon size={16} /></button>;
