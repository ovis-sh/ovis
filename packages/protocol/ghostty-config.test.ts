import { describe, expect, it } from "bun:test";
import { emptyGhostty, foldGhostty, ghosttyThemeNames, parseGhosttyConfig } from "./ghostty-config.ts";

const fold = (text: string, themeFile = false) => {
  const values = emptyGhostty();
  const includes = foldGhostty(values, parseGhosttyConfig(text), themeFile);
  return { values, includes };
};

describe("parseGhosttyConfig", () => {
  it("reads key = value lines as Ghostty does: comments only on their own line, whitespace and CRLF trimmed, one pair of quotes taken off", () => {
    const text = "\ufeff# my config\r\n\r\n  font-family = \"JetBrains Mono\"  \r\nbackground=#282c34\n\t# indented comment\nfont-size   =   13.5\nkeybind = ctrl+z=close_surface\ntitle = \"a \\\"quoted\\\" word\"\nwindow-decoration\n";
    expect(parseGhosttyConfig(text)).toEqual([
      { key: "font-family", value: "JetBrains Mono", quoted: true },
      { key: "background", value: "#282c34", quoted: false },
      { key: "font-size", value: "13.5", quoted: false },
      { key: "keybind", value: "ctrl+z=close_surface", quoted: false },
      { key: "title", value: "a \\\"quoted\\\" word", quoted: true },
      { key: "window-decoration", value: null, quoted: false },
    ]);
  });

  it("keeps a # after the start of a line as part of the value, and skips a line past Ghostty's 4096 limit", () => {
    expect(parseGhosttyConfig(`foreground = #ffffff # not a comment\nfont-family = ${"x".repeat(5000)}\n`)).toEqual([
      { key: "foreground", value: "#ffffff # not a comment", quoted: false },
    ]);
  });
});

describe("foldGhostty", () => {
  it("lets a later line win, and an empty value go back to the default", () => {
    const { values } = fold("font-size = 12\nfont-size = 15\nbackground = 101010\nbackground =\ntheme = Dracula\n");
    expect(values.fontSize).toBe("15");
    expect(values.colors.background).toBeUndefined();
    expect(values.theme).toBe("Dracula");
  });

  it("adds up repeated font-family lines into a fallback list that an empty one clears", () => {
    expect(fold("font-family = Iosevka\nfont-family = Noto Sans CJK KR\n").values.fontFamily).toEqual(["Iosevka", "Noto Sans CJK KR"]);
    expect(fold("font-family = Iosevka\nfont-family =\nfont-family = \"Fira Code\"\n").values.fontFamily).toEqual(["Fira Code"]);
  });

  it("reads palette = N=COLOR with decimal and prefixed indices, the last per index winning, and passes over a bad entry", () => {
    const { values } = fold("palette = 0=#1d1f21\npalette = 1 = #cc6666\npalette = 0x2=b5bd68\npalette = 0o3=#f0c674\npalette = 0b100=#81a2be\npalette = 1=#ff0000\npalette = 256=#ffffff\npalette = x=#ffffff\npalette = 5=\n");
    expect(values.colors.palette).toEqual({ "0": "#1d1f21", "1": "#ff0000", "2": "b5bd68", "3": "#f0c674", "4": "#81a2be" });
    expect(fold("palette = 1=#cc6666\npalette =\npalette = 2=#b5bd68\n").values.colors.palette).toEqual({ "2": "#b5bd68" });
  });

  it("reads a palette index with Zig's _ separators, as Ghostty's base-0 integer parse does", () => {
    expect(fold("palette = 1_0=#abcdef\npalette = 0X0F=#123456\n").values.colors.palette).toEqual({ "10": "#abcdef", "15": "#123456" });
  });

  it("names the other keys once each, keeping none of their values", () => {
    const { values } = fold("keybind = a=b\ncursor-style = bar\nkeybind = c=d\nwindow-padding-x = 4\n");
    expect(values.others).toEqual(["keybind", "cursor-style", "window-padding-x"]);
    expect(JSON.stringify(values)).not.toContain("window-padding-x = 4");
  });

  it("takes scrollback-limit as the older name of scrollback-limit-bytes", () => {
    expect(fold("scrollback-limit = 1000\n").values.scrollbackLimit).toBe("1000");
    expect(fold("scrollback-limit = 1000\nscrollback-limit-bytes = 2000\n").values.scrollbackLimit).toBe("2000");
  });

  it("returns config-file includes in order, a ? one optional unless the value was quoted, an empty one clearing the file's earlier ones", () => {
    expect(fold("config-file = themes/local\nconfig-file = ?machine/extra\nconfig-file = \"?odd name\"\n").includes).toEqual([
      { path: "themes/local", optional: false },
      { path: "machine/extra", optional: true },
      { path: "?odd name", optional: false },
    ]);
    expect(fold("config-file = a\nconfig-file =\nconfig-file = b\n").includes).toEqual([{ path: "b", optional: false }]);
  });

  it("takes neither theme nor config-file from a theme file, as Ghostty ignores both there", () => {
    const { values, includes } = fold("theme = Other\nconfig-file = more\nbackground = #000000\n", true);
    expect(values.theme).toBeUndefined();
    expect(includes).toEqual([]);
    expect(values.colors.background).toBe("#000000");
  });
});

describe("ghosttyThemeNames", () => {
  it("reads one name, an absolute path, or a light and a dark name in either order", () => {
    expect(ghosttyThemeNames("Catppuccin Mocha")).toEqual({ name: "Catppuccin Mocha" });
    expect(ghosttyThemeNames("/home/me/themes/mine")).toEqual({ name: "/home/me/themes/mine" });
    expect(ghosttyThemeNames("light:Rose Pine Dawn,dark:Rose Pine")).toEqual({ dark: "Rose Pine", light: "Rose Pine Dawn" });
    expect(ghosttyThemeNames(" dark: Nord , light: Nord Light ")).toEqual({ dark: "Nord", light: "Nord Light" });
  });

  it("refuses a pair with one side, a side twice or an unknown side", () => {
    expect(ghosttyThemeNames("light:Rose Pine Dawn")).toBeNull();
    expect(ghosttyThemeNames("dark:A,dark:B")).toBeNull();
    expect(ghosttyThemeNames("dim:A,dark:B")).toBeNull();
  });
});
