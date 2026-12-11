import type { KeyboardModes } from "./key-encoding.ts";

/** kitty's flag stack holds this many entries; a push past it drops the oldest (as ghostty keeps it) */
const KITTY_STACK = 8;
const ALTERNATE_SCREENS = new Set([47, 1047, 1049]);
/** the prefixes of the CSI sequences that change how a key is sent */
const PREFIXES = new Set(["?", ">", "<", "=", "!"]);

/** A CSI's top-level parameters as numbers: empty for none, NaN for one with subparameters or other bytes. */
function numbers(params: string): number[] {
  return params === "" ? [] : params.split(";").map((param) => (/^\d+$/.test(param) ? Number(param) : Number.NaN));
}

/**
 * The keyboard modes a program set, followed in hc's stream of its output, carried from frame to frame: the cursor
 * mode (DECCKM), kitty's keyboard flags with a stack for each screen, and xterm's modifyOtherKeys. hc's first paint
 * of an attach sets each of them as the program left them (hc 0.1.23: `CSI = flags ; 1 u` per screen,
 * `CSI > 4 ; level m`, `CSI ? 1 h`), so the attach knows them from its first paint on.
 */
export class KeyModeTracker {
  private applicationCursor = false;
  private modifyOtherKeys = 0;
  private alternate = false;
  private readonly stacks: Record<"main" | "alternate", number[]> = { main: [], alternate: [] };
  private state: "ground" | "escape" | "csi" | "params" = "ground";
  private prefix = "";
  private params = "";

  get modes(): KeyboardModes {
    return { applicationCursor: this.applicationCursor, kittyFlags: this.stack().at(-1) ?? 0, modifyOtherKeys: this.modifyOtherKeys };
  }

  feed(text: string): void {
    let at = this.state === "ground" ? text.indexOf("\x1b") : 0;
    while (at !== -1 && at < text.length) {
      const char = text[at]!;
      if (char === "\x1b") this.state = "escape";
      else {
        switch (this.state) {
          case "ground":
            break;
          case "escape":
            if (char === "c") this.reset();
            this.state = char === "[" ? "csi" : "ground";
            break;
          case "csi":
            // an unprefixed CSI changes no key mode
            this.prefix = char;
            this.params = "";
            this.state = PREFIXES.has(char) ? "params" : "ground";
            break;
          case "params": {
            const code = char.charCodeAt(0);
            if ((code >= 0x30 && code <= 0x39) || char === ";" || char === ":") {
              if (this.params.length < 256) this.params += char;
              break;
            }
            this.final(char);
            this.state = "ground";
            break;
          }
        }
      }
      at = this.state === "ground" ? text.indexOf("\x1b", at + 1) : at + 1;
    }
  }

  private final(char: string): void {
    const params = numbers(this.params);
    switch (`${this.prefix}${char}`) {
      case "?h":
      case "?l":
        // DECCKM as xterm reads it: mode 1 a top-level parameter (`?01h` too; `?1004:1h` is mode 1004's)
        for (const mode of params) {
          if (mode === 1) this.applicationCursor = char === "h";
          if (ALTERNATE_SCREENS.has(mode)) this.alternate = char === "h";
        }
        break;
      case "!p":
        // DECSTR puts the cursor mode back; kitty's flags and modifyOtherKeys stay, as xterm and ghostty keep them
        this.applicationCursor = false;
        break;
      case ">u": {
        const stack = this.stack();
        stack.push(params[0] || 0);
        if (stack.length > KITTY_STACK) stack.shift();
        break;
      }
      case "<u": {
        const stack = this.stack();
        stack.splice(Math.max(0, stack.length - (params[0] || 1)));
        break;
      }
      case "=u":
        this.setFlags(params[0] || 0, params[1] || 1);
        break;
      case ">m":
      case ">n":
        // CSI > 4 ; level m; off with CSI > 4 m, CSI > 4 n, or a bare CSI > m / CSI > n (every resource reset)
        if (params.length === 0 || params[0] === 4) this.modifyOtherKeys = char === "m" ? params[1] || 0 : 0;
        break;
    }
  }

  /** kitty's `CSI = flags ; mode u` on the current entry, made when the stack has none: 1 all bits, 2 set these, 3 reset these */
  private setFlags(flags: number, mode: number): void {
    const stack = this.stack();
    if (stack.length === 0) stack.push(0);
    const current = stack.at(-1)!;
    stack[stack.length - 1] = mode === 2 ? current | flags : mode === 3 ? current & ~flags : flags;
  }

  private stack(): number[] {
    return this.stacks[this.alternate ? "alternate" : "main"];
  }

  /** RIS: every mode back to the terminal's start, on the main screen */
  private reset(): void {
    this.applicationCursor = false;
    this.modifyOtherKeys = 0;
    this.alternate = false;
    this.stacks.main = [];
    this.stacks.alternate = [];
  }
}
