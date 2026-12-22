import { statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { userHome } from "../../../../packages/protocol/user-home.ts";
import { readModelCatalogText } from "../common/model-catalog.ts";

/** An account id as Claude Code writes one, a UUID: a pane's answer carries it, so an email, a path or a token never passes for one */
const ACCOUNT_ID = /^[\w-]{1,64}$/;

/** As the usage report reads it (MAX_READ_BYTES): a larger one names no account there either */
const MAX_CONFIG_BYTES = 1024 * 1024;

const signedInKeys = new Map<string, { stamp: string; key: string }>();

/**
 * The usage-report key (`claude:<accountUuid>`, as the usage report keys its rows) one `.claude.json` names; "" where it names
 * none, null where there is no file, undefined where it cannot be told (a failed stat or read, not JSON). Read again
 * only when the file changes; undefined is not remembered.
 */
function signedInKey(config: string): string | null | undefined {
  let stamp: string;
  // ctime and inode too: a file copied or moved into place can keep the old size and mtime
  try { const stat = statSync(config); stamp = `${stat.mtimeMs}:${stat.ctimeMs}:${stat.ino}:${stat.size}`; } catch (error) {
    signedInKeys.delete(config);
    const code = (error as { code?: unknown }).code;
    return code === "ENOENT" || code === "ENOTDIR" ? null : undefined;
  }
  const known = signedInKeys.get(config);
  if (known?.stamp === stamp) return known.key;
  const source = readModelCatalogText(config, MAX_CONFIG_BYTES);
  let account: unknown;
  try { account = (JSON.parse(source ?? "") as { oauthAccount?: { accountUuid?: unknown } | null } | null)?.oauthAccount?.accountUuid; } catch { signedInKeys.delete(config); return undefined; }
  const id = typeof account === "string" ? account.trim() : "";
  const key = ACCOUNT_ID.test(id) ? `claude:${id}` : "";
  signedInKeys.set(config, { stamp, key });
  return key;
}

/**
 * The usage-report key of the account a Claude Code config directory is signed in as: a default `~/.claude` keeps
 * its `.claude.json` in the home around it (the pane's home, which may not be the server's), any other one in itself.
 * `~/.claude` named by CLAUDE_CONFIG_DIR reads its own, which a transcript path cannot tell apart from the default:
 * when both name an account and they differ, or either cannot be told, null. A `.claude` outside the server's home
 * whose own file names none is signed out, and takes no account from the file around it. Null when none is named.
 */
export function claudeUsageKey(configDir: string): string | null {
  const fold = (path: string) => process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path);
  if (basename(fold(configDir)) !== ".claude") return signedInKey(join(configDir, ".claude.json")) || null;
  const implicit = signedInKey(join(dirname(resolve(configDir)), ".claude.json"));
  const named = signedInKey(join(configDir, ".claude.json"));
  if (implicit === undefined || named === undefined) return null;
  if (named === "" && dirname(fold(configDir)) !== fold(userHome())) return null;
  return implicit && named && implicit !== named ? null : implicit || named || null;
}
