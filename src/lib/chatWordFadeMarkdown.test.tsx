import { afterAll, beforeAll, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { Turn } from "../components/ChatTurn.tsx";
import { Markdown } from "../components/Markdown.tsx";
import { openPage } from "./page.fixture.ts";
import { SettingsProvider } from "./settings.ts";
import { MarkdownTextContext, turnWords, WordFade } from "./chatWordFade.ts";

// bun's navigator has no languages; the i18n under the code block's copy button reads them
const saved = Object.getOwnPropertyDescriptor(navigator, "languages");
beforeAll(() => Object.defineProperty(navigator, "languages", { configurable: true, value: ["en"] }));
afterAll(() => { if (saved) Object.defineProperty(navigator, "languages", saved); else Reflect.deleteProperty(navigator, "languages"); });

/** The delays in the order the page shows them, each with the element it sits on. */
function fades(text: string): { tag: string; delay: number }[] {
  const fade = new WordFade();
  const words = turnWords({ role: "assistant", parts: [{ kind: "text", text }] } as never);
  fade.update(0, words, true, false, 0);
  const draw = { text: (run: string, place: string) => fade.text(run, place), piece: (place: string) => fade.piece(place) };
  const html = renderToStaticMarkup(<SettingsProvider><MarkdownTextContext.Provider value={draw}><Markdown>{text}</Markdown></MarkdownTextContext.Provider></SettingsProvider>);
  return [...html.matchAll(/<(\w+)[^>]*data-chat-word-fade=""[^>]*animation-delay:(\d+)ms/g)].map((match) => ({ tag: match[1]!, delay: Number(match[2]) }));
}

it("a bullet, inline code and a code block fade in their turn after the words before them", () => {
  const shown = fades("Some words first.\n\n- item with `code`\n\n```ts\nconst x = 1;\n```\n\nAfter.");
  const delays = shown.map((piece) => piece.delay);
  expect(delays).toEqual([...delays].sort((a, b) => a - b));
  expect(shown.map((piece) => piece.tag)).toEqual(["span", "span", "span", "li", "span", "span", "span", "div", "span"]);
});

it.each([
  ["bold text", "Before **bold words** after."],
  ["nested emphasis", "Before **bold with *italic words* inside** after."],
  ["a link label", "Before [linked words](https://example.com) after."],
  ["a hard line break", "First line.  \nSecond line."],
  ["a list", "- First item\n- Second item"],
  ["a rule between paragraphs", "Before the rule.\n\n---\n\nAfter the rule."],
  ["a multilevel list", "- First item\n  - Nested **bold** item\n- Last item"],
  ["a quote", "> First **bold** line.\n> Second line."],
  ["a table", "| First | Second |\n| --- | --- |\n| **Bold** | Last |"],
  ["a heading and CJK prose", "## Heading\n\n先に **太字** を表示します。"],
])("reveals %s in reading order", (_label, text) => {
  const delays = fades(text).map((piece) => piece.delay);
  expect(delays.length).toBeGreaterThan(2);
  expect(delays).toEqual([...delays].sort((a, b) => a - b));
});

it("keeps a bold word's node and delay when its closing marks stream in", async () => {
  const page = openPage();
  try {
    const render = (text: string) => page.render(<SettingsProvider>
      <Turn paneId="test" turn={{ role: "assistant", ts: null, parts: [{ kind: "text", text }] }} rowKey="answer"
        live waiting={false} showThinking={false} arrived animateReplyWords />
    </SettingsProvider>);
    await render("Before **bold");
    const bold = page.one("strong [data-chat-word-fade]");
    const delay = bold.getAttribute("style");
    await render("Before **bold words** after.");
    expect(page.container.querySelector("strong [data-chat-word-fade]")).toBe(bold);
    expect(bold.getAttribute("style")).toBe(delay);
    expect(page.one(".markdown").textContent).toBe("Before bold words after.");
  } finally { await page.close(); }
});

it("keeps a period after bold text from taking the next word's fade", async () => {
  const page = openPage();
  try {
    await page.render(<SettingsProvider>
      <Turn paneId="test" turn={{ role: "assistant", ts: null, parts: [{ kind: "text", text: "Before **bold words**. After." }] }} rowKey="answer"
        live={false} waiting={false} showThinking={false} arrived animateReplyWords />
    </SettingsProvider>);
    const words = [...page.container.querySelectorAll("[data-chat-word-fade]")];
    expect(words.map((word) => word.textContent?.trim())).toEqual(["Before", "bold", "words", ".", "After."]);
    expect(words.map((word) => word.getAttribute("style")?.match(/\d+ms/)?.[0])).toEqual(["0ms", "60ms", "120ms", "120ms", "180ms"]);
  } finally { await page.close(); }
});

it("staggers a reply that arrives whole, without fading the user's message", async () => {
  const page = openPage();
  try {
    const text = "First paragraph.\n\nSecond paragraph.";
    await page.render(<SettingsProvider>
      <Turn paneId="test" turn={{ role: "user", ts: null, parts: [{ kind: "text", text: "My question" }] }} rowKey="user"
        live={false} waiting={false} showThinking={false} animateReplyWords />
      <Turn paneId="test" turn={{ role: "assistant", ts: null, parts: [{ kind: "text", text, phase: "final_answer" }] }} rowKey="answer"
        live={false} waiting={false} showThinking={false} arrived animateReplyWords />
    </SettingsProvider>);
    const answer = page.one(".chat-turn-agent");
    expect(answer.hasAttribute("data-fresh")).toBe(false);
    const words = [...answer.querySelectorAll("[data-chat-word-fade]")];
    expect(words.map((word) => word.textContent)).toEqual(["First ", "paragraph.", "Second ", "paragraph."]);
    expect(words.map((word) => word.getAttribute("style")?.match(/\d+ms/)?.[0])).toEqual(["0ms", "60ms", "120ms", "180ms"]);
    expect(page.one(".chat-turn-user").querySelector("[data-chat-word-fade]")).toBeNull();
  } finally { await page.close(); }
});
