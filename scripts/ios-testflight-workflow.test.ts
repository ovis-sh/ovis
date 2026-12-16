import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { backgroundProblems, parseWorkflow, root, scriptProblems } from "./shell-workflow-rules.ts";

const WORKFLOW_PATH = join(root, ".github/workflows/ios-testflight.yml");
const SCHEME_PATH = join(root, "apps/mobile/ios/App/App.xcodeproj/xcshareddata/xcschemes/App.xcscheme");
const workflow = parseWorkflow(WORKFLOW_PATH);
const ios = workflow.jobs["ios"]!;
const steps = ios.steps ?? [];

describe("ios-testflight.yml", () => {
  test("runs only on macos-15 with read-only permissions and clean scripts", () => {
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(ios["runs-on"]).toBe("macos-15");
    expect(scriptProblems(workflow)).toEqual([]);
    expect(backgroundProblems("ios", ios)).toEqual([]);
  });

  test("checks out the release tag, verifies dist-shell attestation, and keeps bundled shell provenance", () => {
    const checkout = steps.find((step) => step.uses?.startsWith("actions/checkout@"));
    expect(checkout?.with?.["ref"]).toBe("refs/tags/${{ inputs.tag }}");
    expect(checkout?.with?.["persist-credentials"] as unknown).toBe(false);

    const shellStep = steps.find((step) => step.name === "Download and verify the release shell");
    expect(shellStep?.run).toContain("gh attestation verify");
    expect(shellStep?.run).toContain("release.yml@refs/heads/main");

    const syncStep = steps.find((step) => step.name === "Sync web assets and verified release shell into iOS");
    expect(syncStep?.env?.["OVIS_APP_SHELL_ARCHIVE"]).toBe("${{ steps.shell.outputs.archive }}");
    expect(syncStep?.env?.["OVIS_APP_SHELL_SHA256"]).toBe("${{ steps.shell.outputs.sha256 }}");
    expect(syncStep?.env?.["OVIS_APP_SHELL_TAG"]).toBe("${{ inputs.tag }}");
  });

  test("never writes secret key IDs or issuer IDs to GITHUB_OUTPUT and always cleans up credentials", () => {
    const prep = steps.find((step) => step.name === "Prepare App Store Connect credentials");
    expect(prep?.run).not.toContain("key_id=$key_id");
    expect(prep?.run).not.toContain("issuer_id=$issuer_id");
    expect(prep?.run).not.toContain("AuthKey_${key_id}");

    const upload = steps.find((step) => step.name === "Upload to TestFlight");
    expect(upload?.run).toContain("<string>app-store-connect</string>");
    expect(upload?.run).toContain("<string>upload</string>");
    expect(upload?.run).toContain("<key>manageAppVersionAndBuildNumber</key>");
    expect(upload?.run).toContain("<false/>");

    const cleanup = steps.find((step) => step.name === "Clean up signing credentials");
    expect(cleanup?.if).toBe("always()");
    expect(cleanup?.run).toContain('rm -rf "$RUNNER_TEMP/asc"');
  });

  test("ships a shared Xcode App scheme matching the App native target", () => {
    expect(existsSync(SCHEME_PATH)).toBe(true);
    const scheme = readFileSync(SCHEME_PATH, "utf8");
    expect(scheme).toContain('BlueprintIdentifier = "504EC3031FED79650016851F"');
    expect(scheme).toContain('BlueprintName = "App"');
  });
});
