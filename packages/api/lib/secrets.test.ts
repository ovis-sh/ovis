import { expect, it } from "bun:test";
import { isSecret } from "./secrets.ts";

const is = (path: string): boolean => isSecret(path.split("/"));

it("knows the sign-in of every account of a program, and its copies", () => {
  for (const path of ["home/.gemini/oauth_creds.json", "home/.codex-work/auth.json", "home/.codex_b/auth.json.bak", "home/.CODEX-work/Auth.json", "home/.claude-work/.credentials.json", "elsewhere/.credentials.json", "home/.claude/.credentials.json~", "home/.codex-work/auth.json.bak-20261102-old", "home/.grok/auth.json", "home/.config/codex/auth.json", "home/.config/github-copilot/apps.json", "home/.gemini/jetski-standalone-oauth-token", "home/.omo/agent/auth.json", "home/.pi/agent/auth.json", "home/.local/share/opencode/auth.json", "shop/.env.local", "shop/.git/config", "shop/tls.key"]) expect([path, is(path)]).toEqual([path, true]);
});

it("leaves a project's own files open", () => {
  for (const path of ["shop/auth.json", "shop/src/oauth_creds.json.ts", "shop/fixtures/.credentials.json.example", "shop/.claude-plugin/auth.json", "shop/.codex-plugin/auth.json", "shop/hosts.json", "shop/locales/auth.json", "shop/opencode/auth.json", "shop/.claude-plugin/plugin.json", "home/.codex-work/config.toml", "home/.gemini/GEMINI.md", "shop/credentials.json", "shop/oauth_creds.ts", "shop/models.json", "shop/config"]) expect([path, is(path)]).toEqual([path, false]);
});
