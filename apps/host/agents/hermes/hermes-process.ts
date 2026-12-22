import { isHermesInstalledLauncher } from "../../../../packages/hc/agent-identity.ts";

/**
 * The foreground process is Hermes itself: its own executable, Python running its entry script,
 * or the installer's inline CLI launcher. Other Python code must not take an approval's keys
 * or a Chat message even when its arguments contain a path named Hermes.
 */
export function isHermesForeground(entry: { name?: string | null; argv0?: string | null; argv?: readonly string[] | null }): boolean {
  const named = (value: string) => {
    const lower = value.toLowerCase();
    return lower === "hermes" || lower === "hermes.exe" || lower.endsWith("/hermes") || lower.endsWith("\\hermes.exe");
  };
  const argv = entry.argv ?? [];
  if (isHermesInstalledLauncher(argv)) return true;
  const first = argv[0] ?? entry.argv0 ?? entry.name ?? "";
  if (named(first)) return true;
  const interpreter = (first.split(/[\\/]/).pop() ?? "").toLowerCase();
  if (!/^python[\d.]*(?:\.exe)?$/u.test(interpreter)) return false;
  // Python's own options before the script, read as Python reads them, combined flags included (-uX opt): -c and -m
  // run something else, -X/-W/-Q take a value (the rest of the argument, or the next one), and a long option this
  // does not know may take one too, so it is no Hermes
  for (let at = 1; at < argv.length; at += 1) {
    const arg = argv[at]!;
    if (arg === "--") return named(argv[at + 1] ?? "");
    if (arg.startsWith("--")) return false;
    if (!arg.startsWith("-") || arg === "-") return named(arg);
    for (let flag = 1; flag < arg.length; flag += 1) {
      const option = arg[flag]!;
      if (option === "c" || option === "m") return false;
      if (option === "X" || option === "W" || option === "Q") {
        if (flag === arg.length - 1) at += 1;
        break;
      }
    }
  }
  return false;
}
