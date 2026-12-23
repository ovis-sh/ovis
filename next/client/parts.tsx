import { useSyncExternalStore } from "react";

const DRAWN = {
  back: <path d="M15 5l-7 7 7 7" />, open: <path d="M9 6l6 6-6 6" />, down: <path d="M12 5v14M5.5 12.500L12 19l6.5-6.5" />, up: <path d="M12 19V5M5.5 11.500L12 5l6.5 6.5" />,
  plus: <path d="M12 5v14M5 12h14" />, close: <path d="M6 6l12 12M18 6L6 18" />, next: <path d="M5 12h12M12.5 6.500L18 12l-5.5 5.5" />, check: <path d="M5 12.500l4.5 4.500L19 7.5" />,
  stop: <rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" />, search: <><circle cx="11" cy="11" r="6.5" /><path d="M16 16l4.5 4.5" /></>,
  folder: <path d="M3 7.500A1.5 1.5 0 014.5 6H9l2 2.200h8.500A1.5 1.5 0 0121 9.700v7.800a1.5 1.5 0 01-1.5 1.500h-15A1.5 1.5 0 013 17.500z" />,
  chat: <path d="M4 6.500A1.5 1.5 0 015.5 5h13A1.5 1.5 0 0120 6.500v8a1.5 1.5 0 01-1.5 1.500H10l-4 3.500V16H5.500A1.5 1.5 0 014 14.500z" />,
  terminal: <><rect x="3.5" y="5" width="17" height="14" rx="2" /><path d="M7.5 9.500l2.7 2.5-2.7 2.500M12.5 15h4" /></>,
  file: <><path d="M7 3.500h7l4 4v13H7z" /><path d="M14 3.500v4h4" /></>,
  settings: <><circle cx="12" cy="12" r="3" /><path d="M12.2 2h-.4a2 2 0 0 0-2 2v.2a2 2 0 0 1-1 1.7l-.4.3a2 2 0 0 1-2 0l-.2-.1a2 2 0 0 0-2.7.7l-.2.4a2 2 0 0 0 .7 2.7l.2.1a2 2 0 0 1 1 1.7v.5a2 2 0 0 1-1 1.8l-.2.1a2 2 0 0 0-.7 2.7l.2.4a2 2 0 0 0 2.7.7l.2-.1a2 2 0 0 1 2 0l.4.3a2 2 0 0 1 1 1.7v.2a2 2 0 0 0 2 2h.4a2 2 0 0 0 2-2v-.2a2 2 0 0 1 1-1.7l.4-.3a2 2 0 0 1 2 0l.2.1a2 2 0 0 0 2.7-.7l.2-.4a2 2 0 0 0-.7-2.7l-.2-.1a2 2 0 0 1-1-1.8v-.5a2 2 0 0 1 1-1.7l.2-.1a2 2 0 0 0 .7-2.7l-.2-.4a2 2 0 0 0-2.7-.7l-.2.1a2 2 0 0 1-2 0l-.4-.3a2 2 0 0 1-1-1.7V4a2 2 0 0 0-2-2z" /></>,
};

export const Icon = ({ name, size = 22 }: { name: keyof typeof DRAWN; size?: number }) => (
  <svg className="icon" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{DRAWN[name]}</svg>
);

/** The marks of the agents: a new one is its file, named by the agent's id. */
const MARKS = new Map(Object.entries(import.meta.glob<string>("./marks/*.svg", { query: "?raw", import: "default", eager: true }))
  .map(([path, svg]) => [path.slice("./marks/".length, -".svg".length), svg]));

/** The agent's mark; an unknown one has its first letter, a plain terminal its icon. */
export function Mark({ agent, size = 22 }: { agent: { id: string; name: string } | null; size?: number }) {
  const svg = agent && MARKS.get(agent.id);
  const style = { width: size, height: size };
  if (svg) return <i className="mark" style={style} aria-hidden="true" dangerouslySetInnerHTML={{ __html: svg }} />;
  return <i className="mark" style={style} aria-hidden="true">{agent ? <b>{agent.name.slice(0, 1).toUpperCase()}</b> : <Icon name="terminal" size={size} />}</i>;
}

/** Whether the window has the one narrow layout, a phone's: one box at a time. */
const narrow = matchMedia("(max-width: 899px)");
const onNarrow = (changed: () => void): (() => void) => { narrow.addEventListener("change", changed); return () => narrow.removeEventListener("change", changed); };
export const useNarrow = (): boolean => useSyncExternalStore(onNarrow, () => narrow.matches);

/** The time, anew every ten seconds, for "8m" and the like. */
let now = Date.now();
export const useNow = (): number => useSyncExternalStore((changed) => {
  const timer = setInterval(() => { now = Date.now(); changed(); }, 10_000);
  return () => clearInterval(timer);
}, () => now);
