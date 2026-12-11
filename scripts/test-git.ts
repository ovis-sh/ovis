/**
 * Every git a test runs, in this process and in the children it spawns (the test herdr server too), reads the
 * tests' own global git config instead of the account's or the machine's. A shared VM's agent can turn on commit
 * signing with a signer that refuses, or set hooks, and a fixture's commit then fails on that VM alone. The tests'
 * config names the fixtures' author; a test's own `-c user.name=` or GIT_CONFIG_GLOBAL still wins.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const config = join(tmpdir(), "ovis-test-gitconfig");
const content = "[user]\n\tname = ovis test\n\temail = test@example.invalid\n";
const written = existsSync(config) ? readFileSync(config, "utf8") : null;
// every test process shares the file: a new one replaces it whole, so no git reads it half written
if (written !== content) {
  const staged = `${config}.${process.pid}`;
  writeFileSync(staged, content);
  renameSync(staged, config);
}
process.env["GIT_CONFIG_GLOBAL"] = config;
process.env["GIT_CONFIG_NOSYSTEM"] = "1";
