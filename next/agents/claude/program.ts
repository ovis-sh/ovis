/** Whether this is a Claude Code that somebody types to: the native one, by its name or its version's path, or the package that node or bun runs. One that another program feeds has no terminal of its own. */
export function ownsTerminal([program = "", ...rest]: readonly string[]): boolean {
  if (rest.some((word) => /^(?:-p|--print|--(?:input|output)-format(?:=.*)?)$/.test(word))) return false;
  return /(?:^|[\\/])claude(?:\.exe)?$|[\\/]claude[\\/]versions[\\/][^\\/]+$/i.test(program)
    || (/(?:^|[\\/])(?:node|bun)(?:\.exe)?$/i.test(program) && /[\\/]@anthropic-ai[\\/]claude-code[\\/]/.test(rest.find((word) => !word.startsWith("-")) ?? ""));
}
