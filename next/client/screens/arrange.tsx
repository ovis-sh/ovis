import { ArrowDownAZ, ArrowDownZA, Clock, ClockArrowDown, ClockArrowUp, Hourglass, Layers } from "lucide-react";
import type { Order } from "../agent-order.ts";
import type { Choice } from "../more.tsx";
import { language, t } from "../words.ts";

const en = { within: "Within a state", withins: { recent: "Recent", wait: "Longest wait", name: "Name" }, ways: { name: ["A to Z", "Z to A"], activity: ["Newest first", "Oldest first"] } satisfies Record<string, [string, string]> };
const ja: typeof en = { within: "同じ状態の中で", withins: { recent: "最近", wait: "待ち時間が長い順", name: "名前" }, ways: { name: ["A から Z", "Z から A"], activity: ["新しい順", "古い順"] } };
const zh: typeof en = { within: "在同一状态内", withins: { recent: "最近", wait: "等待时间最长", name: "名称" }, ways: { name: ["A 到 Z", "Z 到 A"], activity: ["最新优先", "最早优先"] } };
const ko: typeof en = { within: "같은 상태 안에서", withins: { recent: "최근", wait: "오래 기다린 순", name: "이름" }, ways: { name: ["가나다순", "가나다 역순"], activity: ["최근 변경 먼저", "오래된 변경 먼저"] } };
const words = language === "ko" ? ko : language === "ja" ? ja : language === "zh" ? zh : en;

/** The sign of each order of the agents. */
export const ICONS = { state: Clock, workspace: Layers, waiting: Hourglass, activity: ClockArrowDown, name: ArrowDownAZ };
const WITHIN = { recent: ClockArrowDown, wait: Hourglass, name: ArrowDownAZ }, TURNED = { activity: [ClockArrowDown, ClockArrowUp], name: [ArrowDownAZ, ArrowDownZA] } as const;

/** What their menu has to choose from: the orders, and what there is to say more of the one that holds. */
export function choicesOf({ by, within, reverse }: Order, arrange: (change: Partial<Order>) => void): Choice[] {
  const orders = (["state", "workspace", "waiting", "activity", "name"] as const).map((one): Choice => ({ icon: ICONS[one], label: t.orders[one], on: one === by, act: () => arrange({ by: one }), ...one === "state" ? { part: t.sortAgents } : one === "waiting" ? { part: "" } : {} }));
  const more = by === "state" ? (["recent", "wait", "name"] as const).map((one, index): Choice => ({ icon: WITHIN[one], label: words.withins[one], on: one === within, act: () => arrange({ within: one }), ...index === 0 ? { part: words.within } : {} }))
    : by === "activity" || by === "name" ? ([0, 1] as const).map((back): Choice => ({ icon: TURNED[by][back], label: words.ways[by][back]!, on: (back === 1) === reverse, act: () => arrange({ reverse: back === 1 }), ...back ? {} : { part: "" } })) : [];
  return [...orders, ...more];
}
