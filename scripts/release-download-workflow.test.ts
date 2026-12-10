import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { root, workflowAndActionFiles, type Job, type Step, type Workflow } from "./shell-workflow-rules.ts";

const actionlint = "bun ./scripts/actionlint-asset.ts";
const bundle = "bun ./scripts/remote-bundle-assets.ts";
const allowed: Record<string, string> = {
  "ci.yml/fast/Pinned actionlint": actionlint,
  "release-validate.yml/fast/Pinned actionlint": actionlint,
  "remote-bundles.yml/bundle/Pinned bundle herdr": bundle,
  "remote-bundles.yml/bundle-linux/Pinned bundle herdr": bundle,
  "remote-bundles.yml/ssh/Pinned bundle herdr": bundle,
  "remote-bundles-platforms.yml/bundle/Pinned bundle herdr": bundle,
  "setup-ci/action.yml/composite/Fetch released Rust PTY host": "bash ./scripts/ci-pty-host.sh",
  "setup-ci/action.yml/composite/Install checksum-pinned herdr 0.9.3": [
    "release_token=${GITHUB_TOKEN-}",
    "export -n release_token",
    "unset GITHUB_TOKEN",
    'mkdir -p "$RUNNER_TEMP/herdr-bin"',
    'GITHUB_TOKEN="$release_token" bun ./scripts/release-asset.ts https://github.com/herdrdev/herdr/releases/download/v0.9.3/herdr-linux-x86_64 "$RUNNER_TEMP/herdr-bin/herdr"',
    'echo "18a8dc65f1c2fa485884344356dea1cfd911c6f06cf46fa78e193f4087f4dba7  $RUNNER_TEMP/herdr-bin/herdr" | sha256sum --check',
    'chmod +x "$RUNNER_TEMP/herdr-bin/herdr"',
    'echo "$RUNNER_TEMP/herdr-bin" >> "$GITHUB_PATH"',
  ].join("\n"),
  "ci.yml/browser-other/Pinned ffmpeg for the relay media run": [
    "set -euo pipefail",
    'ffmpeg="$(bash scripts/ci-ffmpeg.sh --pinned)"',
    'echo "FFMPEG=$ffmpeg" >> "$GITHUB_ENV"',
  ].join("\n"),
  "windows-terminal-qa.yml/qa/Install checksum-pinned herdr 0.9.3": [
    "$zip = Join-Path $env:RUNNER_TEMP 'herdr-windows-x86_64.zip'",
    "$dir = Join-Path $env:RUNNER_TEMP 'herdr-bin'",
    "bun ./scripts/release-asset.ts https://github.com/herdrdev/herdr/releases/download/v0.9.3/herdr-windows-x86_64.zip $zip",
    "if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }",
    "$hash = (Get-FileHash -Algorithm SHA256 $zip).Hash.ToLowerInvariant()",
    "if ($hash -ne 'c75b1fa49f7a3ba4b8b11789912a6147e4214a3b6fd3556d0f80076c8887d795') {",
    '  Write-Output "::error::herdr-windows-x86_64.zip has SHA-256 $hash, not the pinned one."',
    "  exit 1",
    "}",
    "Expand-Archive -Path $zip -DestinationPath $dir",
    "$dir | Out-File -Append -Encoding utf8 $env:GITHUB_PATH",
  ].join("\n"),
};

test("the job's release token is step-local and each token step runs only reviewed download commands", () => {
  const hasToken = (env: Step["env"]) => Boolean(env?.["GITHUB_TOKEN"]);
  const actual: [string, string | undefined][] = [];
  for (const path of workflowAndActionFiles()) {
    if (!/^\.github\/(?:workflows\/[^/]+|actions\/.+\/action)\.ya?ml$/i.test(path)) continue;
    const task = Bun.YAML.parse(readFileSync(join(root, path), "utf8")) as Partial<Workflow> & { runs?: { steps?: Step[] } };
    expect(hasToken(task.env), path).toBe(false);
    const name = path.replace(/^\.github\/(?:workflows|actions)\//, "");
    const jobs: Record<string, Job> = task.jobs ?? { composite: { steps: task.runs?.steps ?? [] } };
    for (const [job, data] of Object.entries(jobs)) {
      expect(hasToken(data.env), `${name}/${job}`).toBe(false);
      for (const step of data.steps ?? []) {
        if (!hasToken(step.env)) continue;
        const label = `${name}/${job}/${step.name ?? step.id ?? "(unnamed)"}`;
        expect(step.uses, label).toBeUndefined();
        expect(step["working-directory"], label).toBeUndefined();
        const { shell } = step as Step & { shell?: string };
        expect(shell, label).toBe(name === "windows-terminal-qa.yml" ? "pwsh" : name === "setup-ci/action.yml" ? "bash" : undefined);
        expect(step.env, label).toEqual({
          GITHUB_TOKEN: "${{ github.token }}",
          ...(step.name === "Fetch released Rust PTY host" ? { REPOSITORY: "${{ github.repository }}" } : {}),
        });
        actual.push([label, step.run?.trim()]);
      }
    }
  }
  expect(actual.sort(([left], [right]) => left.localeCompare(right))).toEqual(Object.entries(allowed).sort(([left], [right]) => left.localeCompare(right)));
});
