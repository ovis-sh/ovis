import * as z from "zod/mini";
import type { Workspace } from "../protocol/v1.ts";

type Pull = NonNullable<Workspace["pull"]>;

const FRESH_MS = 60_000;
/** Where `gh` is not there, not signed in, or knows no such repository, that seldom changes. */
const WITHOUT_MS = 10 * 60_000;
/** So many branches in one question, which GitHub answers in time. */
const MOST = 50;

const Found = z.object({ data: z.object({ repository: z.record(z.string(), z.object({ nodes: z.array(z.object({
  number: z.number(), url: z.string(), state: z.string(), isDraft: z.boolean(), isCrossRepository: z.boolean(), reviewDecision: z.nullish(z.string()),
  commits: z.object({ nodes: z.array(z.object({ commit: z.object({ statusCheckRollup: z.nullish(z.object({ state: z.string() })) }) })) }),
})) })) }) });

/**
 * The pull request of each workspace's branch, asked with the `gh` that this PC is signed in with: once a minute, once for
 * all branches of a repository. Nobody waits for it: `place` tells what is known by now.
 */
export class Pulls {
  /** By repository, the pull requests by branch, and when to ask again. */
  #repos = new Map<string, { branches: readonly string[]; pulls: Map<string, Pull>; next: number }>();

  constructor(private readonly gh: readonly string[] = ["gh"]) {}

  place(workspaces: readonly Workspace[]): Workspace[] {
    const repos = new Map<string, { folder: string; branches: Set<string> }>();
    for (const { repo, folder, branch } of workspaces) if (repo && folder && branch) {
      const { branches } = repos.get(repo.id) ?? repos.set(repo.id, { folder, branches: new Set() }).get(repo.id)!;
      branches.add(branch);
    }
    for (const id of this.#repos.keys()) if (!repos.has(id)) this.#repos.delete(id);
    for (const [id, { folder, branches }] of repos) {
      const before = this.#repos.get(id), names = [...branches];
      if (before && before.next > Date.now() && names.every((name) => before.branches.includes(name))) continue;
      const now = { branches: names, pulls: before?.pulls ?? new Map<string, Pull>(), next: Date.now() + FRESH_MS };
      this.#repos.set(id, now);
      void this.#ask(folder, names).then((pulls) => { now.pulls = pulls; }, () => { now.next = Date.now() + WITHOUT_MS; });
    }
    return workspaces.map((workspace) => ({ ...workspace, pull: workspace.repo && workspace.branch ? this.#repos.get(workspace.repo.id)?.pulls.get(workspace.branch) : undefined }));
  }

  async #ask(folder: string, all: readonly string[]): Promise<Map<string, Pull>> {
    const branches = all.slice(0, MOST), rest = all.slice(MOST);
    // a name stands in the question as a JSON text, which is one of GraphQL too
    const parts = branches.map((name, i) => `b${i}:pullRequests(headRefName:${JSON.stringify(name)},last:5){nodes{number url state isDraft isCrossRepository reviewDecision commits(last:1){nodes{commit{statusCheckRollup{state}}}}}}`);
    const query = `query($owner:String!,$name:String!){repository(owner:$owner,name:$name){${parts.join(" ")}}}`;
    const run = Bun.spawn([...this.gh, "api", "graphql", "-F", "owner={owner}", "-F", "name={repo}", "-f", `query=${query}`], {
      cwd: folder, stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 20_000, killSignal: "SIGKILL",
      env: { ...process.env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1", GIT_TERMINAL_PROMPT: "0" },
    });
    const { repository } = Found.parse(await new Response(run.stdout).json()).data;
    return new Map([...rest.length ? await this.#ask(folder, rest) : [], ...branches.flatMap((name, i) => {
      // somebody else's fork may have a branch of the same name
      const own = repository[`b${i}`]?.nodes.filter(({ isCrossRepository, url }) => !isCrossRepository && url.startsWith("https://")) ?? [], pull = own.findLast(({ state }) => state === "OPEN") ?? own.at(-1);
      return pull ? [[name, { number: pull.number, url: pull.url, state: stateOf(pull) }] as const] : [];
    })]);
  }
}

function stateOf({ state, isDraft, reviewDecision, commits }: z.infer<typeof Found>["data"]["repository"][string]["nodes"][number]): Pull["state"] {
  if (state !== "OPEN") return state === "MERGED" ? "merged" : "closed";
  if (isDraft) return "draft";
  const checks = commits.nodes.at(-1)?.commit.statusCheckRollup?.state;
  if (checks === "FAILURE" || checks === "ERROR") return "failing";
  if (reviewDecision === "CHANGES_REQUESTED") return "changes";
  return checks === "PENDING" || checks === "EXPECTED" ? "pending" : "open";
}
