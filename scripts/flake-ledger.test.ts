import { describe, expect, it } from "bun:test";
import {
  BOT, LEDGER_LABEL, MAX_COMMENTS, MAX_NEW_ISSUES, OWNER_LABEL, commentBody, hostType, issueBody, issueMark, jobRerunSightings, keyOf, logSightings, openedAndLinked,
  planWrites, queueIssueSightings, reportBody, sightingsIn, sightingsOf, soakDays, staleItems, weekGroups, type LedgerIssue, type Sighting,
} from "./flake-ledger.ts";
import { flakeRecord } from "./queue-flakes.ts";

const AT = "2026-12-10T12:00:00.000Z";
const env = { GITHUB_SERVER_URL: "https://github.com", GITHUB_REPOSITORY: "o/r", GITHUB_RUN_ID: "9", GITHUB_RUN_ATTEMPT: "1", RUNNER_NAME: "vm-pen-cc-03" };
const throttled = { seconds: 60, throttledPercent: 12.5, throttledSeconds: 7.5, memorySomeSeconds: 0.4, memoryFullSeconds: 0, infraSuspect: true };
const sighting = (test: string, run = 9, at = AT): Sighting =>
  sightingsOf(flakeRecord("unit", test, [], { ...env, GITHUB_RUN_ID: String(run) }), "ci", at)[0]!;
const issue = (number: number, test: string, state: "open" | "closed" = "open", labels = [LEDGER_LABEL]): LedgerIssue =>
  ({ number, state, title: `Flaky: ${test}`, body: issueBody(sighting(test)), created_at: "2026-12-01T00:00:00Z", labels: labels.map((name) => ({ name })) });
const bot = (body: string) => ({ body, user: { login: BOT } });

describe("host types", () => {
  it("names the machine each kind of runner runs on", () => {
    expect(["GitHub Actions 1000123", "vm-pen-cc-03", "herdr-ci-devswha-ThinkStation-P620-pr-2", "herdr-ci-devswha-System-Product-Name-appb-1", "herdr-ci-ovis-parts-4", "eamac-ovis-mac-2", "ovis-winvm", "who-knows", null].map(hostType))
      .toEqual(["hosted", "pen-vm", "p620", "old-desktop", "hosthatch", "eamac", "winvm", "other", "unknown"]);
  });
});

describe("sightings", () => {
  it("are one a failed test, carrying the runner, its host type and its numbers", () => {
    const list = sightingsOf(flakeRecord("unit", "scripts/a.test.ts", ["one", "two"], env, throttled), "ci", AT);
    expect(list.map(({ test }) => test)).toEqual(["scripts/a.test.ts > one", "scripts/a.test.ts > two"]);
    expect(list[0]).toMatchObject({ run: "https://github.com/o/r/actions/runs/9/attempts/1", attempt: 1, runner: "vm-pen-cc-03", hostType: "pen-vm", throttledPercent: 12.5, infraSuspect: true });
  });

  it("are one of the whole file when it named no test or more than three", () => {
    expect(sightingsOf(flakeRecord("unit", "scripts/a.test.ts", ["1", "2", "3", "4"], env), "ci", AT).map(({ test, tests }) => [test, tests.length])).toEqual([["scripts/a.test.ts", 4]]);
    expect(sightingsOf(flakeRecord("browser", "scripts/x-regression.ts", [], env), "ci", AT).map(({ test }) => test)).toEqual(["scripts/x-regression.ts"]);
  });

  it("of a job that passed rerun are its failed files, or the job when its log names none", () => {
    const job = { id: 1, name: "Fast checks", conclusion: "failure", runner_name: "herdr-ci-ovis-parts-2" };
    expect(jobRerunSightings(job, "2026-12-10T00:00:00Z FAILED scripts/a.test.ts", "u", 1, "push", "abc", AT).map(({ test, hostType: host }) => [test, host])).toEqual([["scripts/a.test.ts", "hosthatch"]]);
    expect(jobRerunSightings(job, "no names", "u", 1, "push", "abc", AT).map(({ test }) => test)).toEqual(["job: Fast checks"]);
  });
});

describe("the ledger's writes", () => {
  it("opens an issue for a new test, with both labels and its first sighting", () => {
    const { writes } = planWrites([sighting("scripts/a.test.ts")], [], new Map());
    expect(writes).toMatchObject([{ kind: "create", test: "scripts/a.test.ts", title: "Flaky: scripts/a.test.ts", labels: [LEDGER_LABEL, OWNER_LABEL] }]);
    expect(writes[0]!.kind === "create" && keyOf(writes[0]!.body)).toBe("scripts/a.test.ts");
  });

  it("comments on the test's issue, reopens a closed one first, and never comments one sighting twice", () => {
    const open = issue(41, "scripts/a.test.ts");
    const closed = issue(42, "scripts/b.test.ts", "closed");
    const already = sighting("scripts/a.test.ts", 8);
    const { writes } = planWrites([already, sighting("scripts/a.test.ts"), sighting("scripts/b.test.ts"), sighting("scripts/b.test.ts")], [open, closed], new Map([[41, [already]]]));
    expect(writes.map((write) => [write.kind, write.kind === "create" ? write.test : write.number])).toEqual([["comment", 41], ["reopen", 42], ["comment", 42]]);
  });

  it("takes an issue as the ledger's only with the label, which only maintainers can set", () => {
    const { writes } = planWrites([sighting("scripts/a.test.ts")], [issue(41, "scripts/a.test.ts", "open", ["bug"])], new Map());
    expect(writes.map(({ kind }) => kind)).toEqual(["create"]);
  });

  it("keeps to its caps of new issues and comments a run, and counts what it left out", () => {
    const many = Array.from({ length: MAX_NEW_ISSUES + 5 }, (_, n) => sighting(`scripts/t${n}.test.ts`));
    expect(planWrites(many, [], new Map())).toMatchObject({ dropped: 5 });
    const comments = Array.from({ length: MAX_COMMENTS + 3 }, (_, n) => sighting("scripts/a.test.ts", 100 + n));
    const { writes, dropped } = planWrites(comments, [issue(41, "scripts/a.test.ts")], new Map());
    expect([writes.length, dropped]).toEqual([MAX_COMMENTS, 3]);
  });
});

describe("issues and comments as the store", () => {
  it("reads a key only from a mark on a line of its own", () => {
    expect(keyOf(`text\n${issueMark("scripts/a.test.ts > it's `x`")}\n`)).toBe("scripts/a.test.ts > it's `x`");
    expect(keyOf(`quoted ${issueMark("scripts/a.test.ts")}`)).toBeNull();
  });

  it("reads back the sightings its comments carry, from the workflow's token or a maintainer only", () => {
    const one = sighting("scripts/a.test.ts");
    expect(sightingsIn([bot(commentBody(one)), { body: commentBody(sighting("scripts/b.test.ts")), user: { login: "someone" }, author_association: "NONE" }, { body: commentBody(one), user: { login: "devswha" }, author_association: "OWNER" }]))
      .toEqual([one, one]);
  });

  it("links only a run page of the repository, and keeps a runner name to one code span", () => {
    const forged = { ...sighting("scripts/a.test.ts"), run: "javascript:alert(1)", runner: "a`b\nc" };
    expect(commentBody(forged)).toContain("Seen in `javascript:alert(1)`");
    expect(commentBody(forged)).toContain("Runner `a'b c`");
    expect(commentBody(sighting("scripts/a.test.ts"))).toContain("Seen in https://github.com/o/r/actions/runs/9/attempts/1 ");
  });
});

describe("the reports", () => {
  it("group the week's sightings by test, with their host types, and by host type, with their tests", () => {
    const list = [sighting("scripts/a.test.ts"), { ...sighting("scripts/a.test.ts", 10), hostType: "p620", infraSuspect: true }, sighting("scripts/b.test.ts"), sighting("scripts/old.test.ts", 1, "2026-11-01T00:00:00Z")];
    const { byTest, byHost } = weekGroups(list, "2026-12-03T00:00:00Z");
    expect(byTest).toEqual([
      { key: "scripts/a.test.ts", sightings: 2, infraSuspect: 1, others: ["p620", "pen-vm"] },
      { key: "scripts/b.test.ts", sightings: 1, infraSuspect: 0, others: ["pen-vm"] },
    ]);
    expect(byHost.map(({ key, sightings }) => [key, sightings])).toEqual([["pen-vm", 2], ["p620", 1]]);
  });

  it("list open flakes past 72 hours that no open or merged pull request links, counting from the last reopen", () => {
    const now = Date.parse("2026-12-10T00:00:00Z");
    const pr = (state: string, merged: string | null) => ({ event: "cross-referenced", source: { issue: { state, pull_request: { merged_at: merged } } } });
    const old = issue(41, "scripts/a.test.ts");
    expect(openedAndLinked(old, [pr("closed", null)])).toEqual({ openedAt: "2026-12-01T00:00:00Z", linked: false });
    expect(openedAndLinked(old, [pr("open", null)]).linked).toBe(true);
    expect(openedAndLinked(old, [pr("closed", "2026-12-02T00:00:00Z")]).linked).toBe(true);
    expect(openedAndLinked(old, [{ event: "reopened", created_at: "2026-12-09T00:00:00Z" }]).openedAt).toBe("2026-12-09T00:00:00Z");
    const items = staleItems([
      { issue: { ...old, labels: [{ name: LEDGER_LABEL }, { name: OWNER_LABEL }] }, openedAt: "2026-12-01T00:00:00Z", linked: false },
      { issue: issue(42, "scripts/b.test.ts"), openedAt: "2026-12-01T00:00:00Z", linked: true },
      { issue: issue(43, "scripts/c.test.ts"), openedAt: "2026-12-09T00:00:00Z", linked: false },
      { issue: issue(44, "scripts/d.test.ts", "closed"), openedAt: "2026-12-01T00:00:00Z", linked: false },
    ], now);
    expect(items).toEqual([{ number: 41, test: "scripts/a.test.ts", openedAt: "2026-12-01T00:00:00Z", owner: OWNER_LABEL }]);
    expect(reportBody(items, weekGroups([], AT), "o/r", 7, AT)).toContain("### Open flakes older than 72 hours with no linked pull request: 1");
  });
});

describe("the soak's numbers", () => {
  it("count each day's finished soak runs and the tests the soak saw before any other run did", () => {
    const now = Date.parse("2026-12-11T12:00:00Z");
    const runs = [
      { created_at: "2026-12-10T01:00:00Z", conclusion: "success" }, { created_at: "2026-12-10T05:00:00Z", conclusion: "failure" },
      { created_at: "2026-12-11T01:00:00Z", conclusion: "success" }, { created_at: "2026-12-11T11:00:00Z", conclusion: null },
    ];
    const soak = (test: string, at: string): Sighting => ({ ...sighting(test, 1, at), source: "soak" });
    const list = [soak("scripts/new.test.ts", "2026-12-10T05:10:00Z"), soak("scripts/new.test.ts", "2026-12-11T01:10:00Z"), sighting("scripts/old.test.ts", 1, "2026-12-10T00:00:00Z"), soak("scripts/old.test.ts", "2026-12-11T01:20:00Z")];
    expect(soakDays(runs, list, 2, now)).toEqual([
      { day: "2026-12-10", runs: 2, failedRuns: 1, newFlakes: 1 },
      { day: "2026-12-11", runs: 1, failedRuns: 0, newFlakes: 0 },
    ]);
    expect(reportBody([], weekGroups([], AT), "o/r", 7, AT, soakDays(runs, list, 2, now))).toContain("| 2026-12-10 | 2 | 1 | 1 |");
  });
});

describe("folding the old stores in", () => {
  it("reads pr-merge's flakes.log, this repository's lines only, a job without a file as the job", () => {
    const log = [
      "2026-11-30T15:29:23Z\tdevswha/ovis\t46437734257\t1\tBrowser regression (other scripts 1/3)\tscripts/deep-link-demo-regression.ts:686\t5df4ea407",
      "2026-12-10T05:30:01Z\tovis-sh/ovis\t48476035043\t1\tIntegration and browser\t-\t4d4872b2c",
      "2026-12-10T05:30:01Z\tsomeone/fork\t1\t1\tFast checks\tscripts/x.test.ts:1\tabc",
    ].join("\n");
    expect(logSightings(log, ["ovis-sh/ovis", "devswha/ovis"]).map(({ test, run, at }) => [test, run, at])).toEqual([
      ["scripts/deep-link-demo-regression.ts", "https://github.com/ovis-sh/ovis/actions/runs/46437734257/attempts/1", "2026-11-30T15:29:23Z"],
      ["job: Integration and browser", "https://github.com/ovis-sh/ovis/actions/runs/48476035043/attempts/1", "2026-12-10T05:30:01Z"],
    ]);
  });

  it("reads the old tracking issue's comments, a crashed file's tests of one run as one sighting", () => {
    const old = (file: string, test: string, run: string) => ({
      body: `\`${file}\` (unit) failed, then passed when run again, in a merge queue run. That did not fail the job; fix the race so it stops.\n\n- Test: \`${test}\`\n- Run: ${run}\n- Runner: \`vm-pen-cc-04\`, job \`fast\`\n\n<!-- queue-flake: x -->`,
      user: { login: BOT }, created_at: "2026-12-07T00:00:00Z",
    });
    const run = "https://github.com/ovis-sh/ovis/actions/runs/1/attempts/2";
    const comments = [old("scripts/a.test.ts", "one", run), ...["1", "2", "3", "4"].map((test) => old("scripts/crash.test.ts", test, run)), { ...old("scripts/b.test.ts", "x", run), user: { login: "someone" } }];
    expect(queueIssueSightings(comments).map(({ test, attempt, hostType: host }) => [test, attempt, host])).toEqual([
      ["scripts/a.test.ts > one", 2, "pen-vm"],
      ["scripts/crash.test.ts", 2, "pen-vm"],
    ]);
  });
});
