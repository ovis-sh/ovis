import ignore, { type Ignore } from "ignore";

type RuleSet = { readonly prefix: string; readonly rules: Ignore };

/** Gitignore rules used by senpi's skill discovery, scoped to the directory that supplied them. */
export class SkillIgnore {
  private readonly ruleSets: RuleSet[] = [];

  add(content: string, prefix = ""): void {
    this.ruleSets.push({ prefix, rules: ignore({ ignorecase: true }).add(content) });
  }

  ignores(path: string): boolean {
    let ignored = false;
    for (const { prefix, rules } of this.ruleSets) {
      if (prefix && !path.startsWith(prefix)) continue;
      const relative = prefix ? path.slice(prefix.length) : path;
      if (!relative || relative.startsWith("/")) continue;
      const result = rules.test(relative);
      if (result.ignored || result.unignored) ignored = result.ignored;
    }
    return ignored;
  }
}
