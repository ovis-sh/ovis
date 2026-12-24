import { Bell, BellOff, BellRing } from "lucide-react";
import { useSyncExternalStore } from "react";
import { alertsMissed, alertsOn, canAlert, TURNED, turnOff, turnOn, whyNone } from "./alerts.ts";
import { TOOL } from "./parts.tsx";
import { language, t } from "./words.ts";

/** Why no alerts come, and what helps. */
export const WHY = {
  en: {
    https: "Alerts need an address with https, and this one has none. Settings > PCs & devices has one through Tailscale.",
    home: "On an iPhone or iPad alerts come only to the app on the Home Screen: Share > Add to Home Screen, and turn them on there.",
    browser: "This browser cannot get alerts.",
    unmade: "Alerts come only while this page is open: this device's push subscription could not be made. Check that push messaging is allowed in its settings, then try again.",
    brave: "Alerts come only while this page is open: Brave would not make a push subscription. Turn on Use Google services for push messaging in Brave's privacy settings, then try again.",
  },
  ko: {
    https: "알림은 https 주소에서만 켤 수 있는데, 이 주소에는 https가 없어요. 설정 > PC와 기기에서 Tailscale로 https 주소를 받을 수 있어요.",
    home: "iPhone과 iPad에서는 홈 화면에 추가한 앱에만 알림이 와요. 공유 > 홈 화면에 추가를 누르고, 거기서 켜세요.",
    browser: "이 브라우저는 알림을 받을 수 없어요.",
    unmade: "이 페이지가 열려 있는 동안에만 알림이 와요. 이 기기의 푸시 구독을 만들지 못했어요. 기기 설정에서 푸시 메시지가 허용됐는지 확인하고 다시 시도하세요.",
    brave: "이 페이지가 열려 있는 동안에만 알림이 와요. Brave가 푸시 구독을 만들지 않았어요. Brave 개인정보 설정에서 \"Use Google services for push messaging\"을 켜고 다시 시도하세요.",
  },
}[language];
/** What is wrong where no address was made. */
export const unmade = (): string => "brave" in navigator ? WHY.brave : WHY.unmade;

/** Whether the alerts of this device are on, and what is to be said of that for a moment. To turn them on may take longer than somebody stays on the screen they did it from. */
let now = { on: alertsOn(), said: "" }, silence: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
const set = (change: Partial<typeof now>): void => { now = { ...now, ...change }; for (const listener of listeners) listener(); };
const listen = (listener: () => void): (() => void) => { listeners.add(listener); return () => listeners.delete(listener); };
// another window turned them on or off, perhaps one of the old client
for (const type of ["storage", TURNED]) window.addEventListener(type, () => set({ on: alertsOn() }));

async function turn(): Promise<void> {
  const { on } = now, why = whyNone();
  if (why) set({ said: WHY[why] });
  else try {
    const is = on ? (await turnOff(), false) : await turnOn();
    set({ on: is, said: is ? t.alertsOn : on ? t.alertsOff : t.alertsBlocked });
  } catch (error) { console.warn(error); set({ said: alertsMissed() ? unmade() : t.alertsFailed }); }
  clearTimeout(silence);
  // as long as it takes to read it
  silence = setTimeout(() => set({ said: "" }), 3_000 + now.said.length * 60);
}

export function useAlerts() {
  const { on, said } = useSyncExternalStore(listen, () => now);
  const why = whyNone();
  return { can: canAlert() || why !== null, icon: why ? BellOff : on ? BellRing : Bell, on, turn: () => void turn(), said };
}

export const AlertButton = ({ can, icon: Icon, on, turn }: ReturnType<typeof useAlerts>) => can && <button type="button" className={TOOL} aria-label={t.alerts} title={`${t.alerts} · ${t.alertsNow(on)}`} aria-pressed={on} onClick={turn}><Icon size={16} /></button>;
