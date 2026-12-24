import { expect, it } from "bun:test";

const themes = [...(await Bun.file(new URL("./themes.css", import.meta.url)).text()).matchAll(/^(:root|\[data-theme.*\]) \{([^}]*--code:[^}]*)\}/gm)]
  .map(([, of, names]) => [of!, new Map([...names!.matchAll(/--([\w-]+): (#[0-9a-f]{6});/g)].map(([, name, colour]) => [name!, colour!]))] as const);
const light = (colour: string): number => [.2126, .7152, .0722].reduce((sum, share, i) => { const part = parseInt(colour.slice(1 + 2 * i, 3 + 2 * i), 16) / 255; return sum + share * (part <= .04045 ? part / 12.92 : ((part + .055) / 1.055) ** 2.4); }, .05);
const apart = (one: string, other: string): number => { const [a, b] = [light(one), light(other)]; return Math.max(a, b) / Math.min(a, b); };

it("tells a box of code from the page by its ground alone, and its words from that ground, in every theme", () => {
  expect(themes).toHaveLength(10);
  for (const [of, colours] of themes) {
    const code = colours.get("code")!, words = [...colours].filter(([name]) => /^(?:s-.*|text|dim)$/.test(name));
    expect({ of, ground: apart(code, colours.get("panel")!) > 1.05, hard: words.filter(([, colour]) => apart(code, colour) < 4.5) }).toEqual({ of, ground: true, hard: [] });
  }
});
