// What a shell's line editor does with typed bytes, on the page itself: it draws them back and keeps the line.
import type { Engine } from "./engine.ts";

export class FakeShell {
  line = "";
  readonly lines: string[] = [];
  constructor(engine: Engine, private readonly told: (shell: FakeShell) => void = () => {}) {
    engine.onData((data) => {
      if (data.startsWith("\x1b")) return;
      for (const char of data) {
        if (char === "\r") { this.lines.push(this.line); this.line = ""; void engine.write("\r\n$ "); }
        else if (char === "\x7f") {
          const last = [...this.line].at(-1);
          if (last === undefined) continue;
          this.line = this.line.slice(0, -last.length);
          void engine.write("\r\x1b[K$ " + this.line);
        } else if (char >= " ") { this.line += char; void engine.write(char); }
      }
      this.told(this);
    });
  }
}
