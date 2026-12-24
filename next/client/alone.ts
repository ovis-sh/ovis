import type { Item } from "./news.ts";
import { worker } from "./worker.ts";
import { language } from "./words.ts";

const WORDS = { en: { done: "Finished.", failed: "Stopped on an error" , asks: "Waits for an answer" }, ko: { done: "다 끝났어요.", failed: "오류로 멈췄어요", asks: "답을 기다려요" } }[language];
const MOST = 200;
const tagOf = ({ address, pane }: Item): string => `alone ${address}|${pane.id}`;

/**
 * An alert that a page shows by itself while nobody sees it, where no push brings one, as in Brave until somebody allows
 * that there. It looks like one that was pushed, and the same worker opens the pane on a tap (sw.js).
 */
export async function show(item: Item): Promise<void> {
  const { key, address, pane, question } = item, tag = tagOf(item), pc = /^\/pc\/(.+)$/.exec(address)?.[1];
  const words = question ? [question.text, question.about].filter(Boolean).join("\n") || WORDS.asks : pane.said ?? WORDS[pane.failed ? "failed" : "done"];
  await (await worker()).showNotification(pane.title || pane.agent?.name || "Ovis", {
    icon: "/icons/icon-192.png?v=sheep2", badge: "/icons/badge-96.png?v=sheep2", tag, body: words.length > MOST ? `${words.slice(0, MOST)}…` : words,
    data: { kind: "call", mark: key, tag, language, title: pane.title, pane: pane.id, ...pc !== undefined && { pc: decodeURIComponent(pc) } },
  });
}

/** What it called for is over. */
export async function over(item: Item): Promise<void> {
  for (const shown of await (await worker()).getNotifications({ tag: tagOf(item) })) if ((shown.data as { mark?: string } | null)?.mark === item.key) shown.close();
}
