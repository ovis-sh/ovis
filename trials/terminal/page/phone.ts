// Five things only a real phone and a real person can answer, in two minutes: which of three terminals types, scrolls,
// selects and looks best. They are called 가, 나 and 다 in an order of chance until the end. No shell runs behind it.
import type { Terminal } from "@xterm/xterm";
import { createTouchFling, createVelocityTracker } from "../../../apps/web/src/lib/touchFling.ts";
import type { Engine, EngineName } from "./engine.ts";
import { openEngine } from "./engines.ts";
import { loadRecording } from "./recording.ts";
import { FakeShell } from "./shell.ts";

const NAMES: Partial<Record<EngineName, string>> = { ovis: "지금 Ovis", "xterm+input": "xterm.js + Ovis 입력", "wterm+input": "wterm + Ovis 입력" };
const order = (Object.keys(NAMES) as EngineName[]).map((name) => [Math.random(), name] as const).sort(([a], [b]) => a - b).map(([, name]) => name);
const LETTERS = ["가", "나", "다"];
interface Step { key: string; title: string; what: string; best: string; show(engine: Engine, name: EngineName): Promise<void> | void }
const answers: Record<string, unknown> = { order };
const typed: Record<string, Record<string, unknown>> = {};
const byId = (id: string): HTMLElement => document.getElementById(id)!;

/** the shell's line for this step and engine, and whether the last row stays over the keyboard */
function shell(step: string, engine: Engine, name: EngineName): void {
  void engine.write("$ ");
  const kept = (typed[step] ??= {})[name] = {} as Record<string, unknown>;
  new FakeShell(engine, ({ lines, line }) => {
    kept["text"] = [...lines, line].join("⏎");
    setTimeout(() => {
      const box = engine.screen(), row = engine.rows().cursorY + 1;
      kept["promptInView"] = box.y + box.height * row / engine.term.rows <= (visualViewport?.height ?? innerHeight) + 1;
      kept["pageHeight"] = Math.round(visualViewport?.height ?? innerHeight);
    }, 60);
  });
}

let ticking: ReturnType<typeof setInterval> | undefined;
const STEPS: Step[] = [
  { key: "typing", title: "1. 한글 치기", what: "화면을 눌러 “안녕하세요 반갑습니다”를 치고 엔터를 누르세요. 가, 나, 다 모두요.", best: "치는 느낌이 가장 좋은 것", show: (engine, name) => shell("typing", engine, name) },
  { key: "voice", title: "2. 말로 치기", what: "화면을 누르고 키보드의 마이크로 짧은 문장을 말하세요.", best: "제대로 받아 적은 것", show: (engine, name) => shell("voice", engine, name) },
  { key: "scroll", title: "3. 밀어 올리기", what: "출력이 계속 나옵니다. 위아래로 쓸어 지난 줄을 보세요.", best: "가장 부드러운 것", show: async (engine) => {
    await engine.write(Array.from({ length: 1500 }, (_, i) => `\x1b[3${(i % 6) + 1}m${String(i).padStart(4, "0")}\x1b[0m 지난 출력 줄입니다 build step ${i} ok\r\n`).join(""));
    let count = 0;
    ticking = setInterval(() => void engine.write(`\x1b[36m새 출력 ${++count}\x1b[0m 이 줄은 계속 늘어납니다\r\n`), 200);
  } },
  { key: "select", title: "4. 길게 눌러 고르기", what: "단어를 길게 눌러 고르고 손잡이를 끌어 보세요. 이 페이지에서는 하나만 됩니다. 지금 쓰는 Ovis의 고르기와 견주어 주세요.", best: "", show: (engine) => engine.write(Array.from({ length: 12 }, (_, i) => `${i} 단어를 길게 눌러 고르세요 select this word\r\n`).join("")) },
  { key: "look", title: "5. 보기 좋은 화면", what: "같은 화면입니다. 글자와 상자를 보세요.", best: "가장 보기 좋은 것", show: async (engine) => {
    // the recording as it is, at the size this phone gives
    const glyphs = await loadRecording("glyphs-phone-core");
    await engine.write(glyphs.events.filter(([, kind]) => kind === "o").map(([, , data]) => data).join(""));
  } },
];

let engine: Engine | null = null;
let step = 0, chosen = 0;
const seen = new Set<number>();

function fit(): void {
  if (!engine) return;
  const box = engine.screen(), stage = byId("stage");
  const cols = Math.floor(stage.clientWidth / (box.width / engine.term.cols)), rows = Math.max(3, Math.floor(stage.clientHeight / (box.height / engine.term.rows)));
  if (cols > 10 && (cols !== engine.term.cols || rows !== engine.term.rows)) engine.resize(cols, rows);
}

/** xterm.js has no touch scrolling: what Ovis's own touch code would do for it, with its fling */
function touchScroll(host: HTMLElement, term: Terminal): void {
  const fling = createTouchFling(), speed = createVelocityTracker();
  let last = 0, rest = 0;
  const travel = (pixels: number): boolean => { const height = engine!.screen().height / term.rows; rest += pixels; const lines = Math.trunc(rest / height); rest -= lines * height; if (lines) term.scrollLines(-lines); return true; };
  host.ontouchstart = (event) => { fling.cancel(); last = event.touches[0]!.clientY; speed.reset(); speed.add(event.timeStamp, last); };
  host.ontouchmove = (event) => { const y = event.touches[0]!.clientY; speed.add(event.timeStamp, y); travel(y - last); last = y; };
  host.ontouchend = (event) => fling.start(speed.release(event.timeStamp), travel, () => {});
}

async function show(): Promise<void> {
  clearInterval(ticking);
  engine?.dispose();
  const host = byId("host");
  host.replaceChildren(); host.ontouchstart = host.ontouchmove = host.ontouchend = null;
  const name = order[chosen]!;
  engine = await openEngine(name, host, { phone: true, cols: 44, rows: 20, scrollback: 5000, renderer: "dom" });
  if (name === "xterm+input") touchScroll(host, engine.raw as Terminal);
  await engine.write("");
  fit();
  await STEPS[step]!.show(engine, name);
  seen.add(chosen);
  draw();
}

function choices(id: string, labels: string[], pressed: number, pick: (index: number) => void): void {
  byId(id).replaceChildren(...labels.map((label, index) => { const button = document.createElement("button"); button.textContent = label; button.setAttribute("aria-pressed", String(index === pressed)); button.onclick = () => pick(index); return button; }));
}

function draw(): void {
  const { key, title, what, best } = STEPS[step]!;
  byId("title").textContent = title;
  byId("what").textContent = what;
  const single = key === "select";
  byId("engines").hidden = single; byId("engines").style.display = single ? "none" : "";
  if (!single) choices("engines", LETTERS, chosen, (index) => { chosen = index; void show(); });
  const labels = single ? ["지금보다 나음", "비슷함", "지금이 나음"] : [...LETTERS.map((letter) => `${letter} 좋음`), "비슷함"];
  choices("answers", labels, typeof answers[`${key}#`] === "number" ? answers[`${key}#`] as number : -1, (index) => {
    answers[`${key}#`] = index;
    answers[key] = single ? labels[index] : index < 3 ? order[index] : "same";
    draw();
  });
  byId("answers").setAttribute("aria-label", best);
  if (best) byId("what").textContent = `${what} ${best}을 고르세요.`;
  (byId("next") as HTMLButtonElement).textContent = step === STEPS.length - 1 ? "보내기" : answers[key] === undefined ? "건너뛰기" : "다음";
}

async function finish(): Promise<void> {
  clearInterval(ticking);
  engine?.dispose(); engine = null;
  const body = { at: new Date().toISOString(), device: navigator.userAgent, ratio: devicePixelRatio, width: innerWidth, order, answers: Object.fromEntries(STEPS.map(({ key }) => [key, answers[key] ?? null])), typed };
  const sent = await fetch("results", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((answer) => answer.ok, () => false);
  const end = document.createElement("div");
  end.id = "end";
  end.innerHTML = `<h1>${sent ? "고맙습니다. 저장했습니다." : "저장하지 못했습니다."}</h1><p>${sent ? "이제 닫아도 됩니다." : "이 화면을 찍어 보내 주세요."}</p>`;
  const table = document.createElement("table");
  for (const [index, name] of order.entries()) { const row = table.insertRow(); row.insertCell().textContent = LETTERS[index]!; row.insertCell().textContent = NAMES[name]!; row.insertCell().textContent = String(typed["typing"]?.[name]?.["text"] ?? ""); }
  end.append(table);
  document.body.replaceChildren(end);
}

byId("next").onclick = () => {
  if (step === STEPS.length - 1) { void finish(); return; }
  step++; seen.clear();
  chosen = STEPS[step]!.key === "select" ? order.indexOf("wterm+input") : 0;
  void show();
};
// iOS lays its keyboard over the page; the page is made as tall as what is left
const settle = (): void => { document.body.style.height = `${visualViewport?.height ?? innerHeight}px`; scrollTo(0, 0); fit(); };
visualViewport?.addEventListener("resize", settle);
addEventListener("resize", settle);
void Promise.all(["13px 'JetBrains Mono Web'", "bold 13px 'JetBrains Mono Web'", "13px 'Ovis Powerline'"].map((font) => document.fonts.load(font, "W\ue0b0"))).then(show);
