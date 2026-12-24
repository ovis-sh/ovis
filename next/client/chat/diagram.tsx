import mermaid from "mermaid";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { useNarrow } from "../parts.tsx";
import { Picture } from "./picture.tsx";

/** Longer ones stay code: drawing one takes the page with it for as long as it lasts. */
const LONGEST = 20_000, KEPT = 64;
/** The least width of a chat on a PC. A Gantt chart takes the width it is drawn in, and its words shrink with it. */
const WIDTH = 820;

/** What was drawn, by its colours and its words, so that one that comes back into view has its height at once. */
const drawn = new Map<string, string | null>();
let coloured = "", count = 0, turn = Promise.resolve();

const root = document.documentElement;
const theme = (): string => `${root.dataset["theme"]} ${root.dataset["palette"]}`;
function onTheme(changed: () => void): () => void {
  const watch = new MutationObserver(changed);
  watch.observe(root, { attributeFilter: ["data-theme", "data-palette"] });
  return () => watch.disconnect();
}

/** Its own colours are lilac on white; these are the page's. */
function colours(): Record<string, string | boolean | object> {
  const style = getComputedStyle(root), of = (name: string): string => style.getPropertyValue(`--${name}`).trim().slice(0, 7);
  const [panel, raised, line, text, dim, strong, accent] = ["panel", "raised", "line-strong", "text", "dim", "strong", "accent"].map(of) as [string, string, string, string, string, string, string];
  const dark = root.dataset["theme"] !== "light", on = dark ? of("bg") : "#ffffff", many = ["accent", "s-string", "s-number", "s-meta", "s-keyword", "s-type", "s-function", "done"].map(of);
  const each = (name: string, n: number, value: (i: number) => string, from = 0): object => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${name}${i + from}`, value(i)]));
  const nth = (i: number): string => many[i % many.length]!, turns = (i: number): string => i % 2 ? raised : panel;
  return {
    darkMode: dark, background: panel, fontFamily: "sans-serif", fontSize: "14px", textColor: text, titleColor: strong, lineColor: dim, dropShadow: "none", useGradient: false,
    primaryColor: raised, primaryTextColor: text, primaryBorderColor: line, secondaryColor: raised, secondaryTextColor: text, secondaryBorderColor: line, tertiaryColor: panel, tertiaryTextColor: text, tertiaryBorderColor: line,
    mainBkg: raised, nodeBorder: line, clusterBkg: of("bg"), clusterBorder: line, edgeLabelBackground: panel, noteBkgColor: raised, noteTextColor: text, noteBorderColor: accent,
    actorBkg: raised, actorBorder: line, actorTextColor: text, actorLineColor: dim, signalColor: dim, signalTextColor: text, sequenceNumberColor: on, activationBkgColor: raised, activationBorderColor: accent,
    taskBkgColor: accent, taskBorderColor: accent, taskTextColor: on, taskTextDarkColor: on, taskTextLightColor: on, taskTextOutsideColor: text, activeTaskBkgColor: nth(6), activeTaskBorderColor: nth(6), doneTaskBkgColor: dim, doneTaskBorderColor: dim,
    critBkgColor: nth(4), critBorderColor: nth(4), gridColor: line, todayLineColor: nth(4), sectionBkgColor: raised, altSectionBkgColor: panel, sectionBkgColor2: raised,
    pieStrokeColor: panel, pieOuterStrokeColor: line, pieTitleTextColor: strong, pieSectionTextColor: on, pieLegendTextColor: text, pieOpacity: "1", scaleLabelColor: on, commitLabelColor: text, commitLabelBackground: raised, tagLabelColor: text, tagLabelBackground: raised, tagLabelBorder: line,
    quadrantPointFill: accent, quadrantPointTextFill: text, quadrantTitleFill: strong, quadrantXAxisTextFill: text, quadrantYAxisTextFill: text, quadrantInternalBorderStrokeFill: line, quadrantExternalBorderStrokeFill: line,
    xyChart: { backgroundColor: panel, titleColor: strong, plotColorPalette: many.join(","), xAxisLabelColor: dim, xAxisTitleColor: text, xAxisTickColor: line, xAxisLineColor: line, yAxisLabelColor: dim, yAxisTitleColor: text, yAxisTickColor: line, yAxisLineColor: line },
    ...each("pie", 12, nth, 1), ...each("cScale", 12, nth), ...each("cScaleLabel", 12, () => on), ...each("git", 8, nth), ...each("gitBranchLabel", 8, () => on), ...each("quadrant", 4, turns, 1).valueOf(),
    quadrant1TextFill: text, quadrant2TextFill: text, quadrant3TextFill: text, quadrant4TextFill: text,
  };
}

/** On a phone a flowchart across the page would shrink until nobody can read it: there it goes down. */
const downwards = (code: string): string => code.replace(/^((?:\s*%%.*\n|\s*\n|---\n[\s\S]*?\n---\n)*\s*(?:flowchart|graph))[ \t]+(?:LR|RL)(?=[ \t]*(?:;|\n|$))/, "$1 TD");

/** The address of a picture of it; null where it is no diagram. One at a time: Mermaid has one page to measure in, and one set of colours. */
function draw(code: string, key: string, now: string): Promise<string | null> {
  const done = turn.then(async () => {
    if (drawn.has(key)) return drawn.get(key)!;
    // what an agent wrote sets no rules: `strict` lets no HTML and no click through, and `secure` names what its first lines may not change
    if (coloured !== now) mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: "base", themeVariables: colours(), themeCSS: ".node rect { rx: 8px; ry: 8px; } .edgeLabel { font-size: 12px; } foreignObject { overflow: visible; }", secure: ["secure", "securityLevel", "startOnLoad", "maxTextSize", "maxEdges", "suppressErrorRendering", "theme", "themeVariables", "themeCSS", "fontFamily", "altFontFamily", "dompurifyConfig"] });
    coloured = now;
    const desk = document.createElement("div");
    desk.style.cssText = `max-width:${WIDTH}px`;
    document.body.append(desk);
    let picture: string | null = null;
    try {
      const { svg } = await mermaid.render(`diagram-${count++}`, code, desk), image = new DOMParser().parseFromString(svg, "text/html").querySelector("svg")!, [, , width, height] = image.getAttribute("viewBox")!.split(/[\s,]+/);
      image.setAttribute("width", width!);
      image.setAttribute("height", height!);
      // shown as a picture: whatever got through, a picture runs nothing, fetches nothing and has no way to the page
      picture = `data:image/svg+xml,${encodeURIComponent(new XMLSerializer().serializeToString(image))}`;
    } catch { /* it stays code */ } finally { desk.remove(); }
    if (drawn.size >= KEPT) drawn.delete(drawn.keys().next().value!);
    // a Gantt chart has a line for today
    if (!/^\s*gantt\b/m.test(code)) drawn.set(key, picture);
    return picture;
  });
  turn = done.then(() => {}, () => {});
  return done;
}

/** A Mermaid diagram; `children`, its code, until it is drawn and where it cannot be. */
export function Diagram({ code: written, children }: { code: string; children: ReactNode }) {
  const now = useSyncExternalStore(onTheme, theme), code = useNarrow() ? downwards(written) : written, key = `${now}\n${code}`;
  const [shown, setShown] = useState<{ key: string; picture: string | null } | null>(null);
  const picture = drawn.get(key) ?? (shown?.key === key ? shown.picture : null);
  useEffect(() => {
    if (picture !== null || code.length > LONGEST) return;
    let here = true;
    void draw(code, key, now).then((picture) => { if (here) setShown({ key, picture }); });
    return () => { here = false; };
  }, [code, key, now, picture]);
  return picture === null ? <>{children}</> : <Picture src={picture} label={/^\s*(?:accTitle|title)\s*:?\s*(.+)$/m.exec(code)?.[1] ?? null} />;
}
