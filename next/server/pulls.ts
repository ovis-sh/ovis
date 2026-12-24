import * as z from "zod/mini";
import type { Stretch } from "../agents/agent.ts";
import type { Entry, Workspace } from "../protocol/v1.ts";
import type { Chats } from "./chats.ts";

type Pull = NonNullable<Workspace["pulls"]>[number];

const FRESH_MS = 60_000;
/** Where `gh` is not there, not signed in, or knows no such repository, that seldom changes. */
const WITHOUT_MS = 10 * 60_000;
/** So many branches in one question, which GitHub answers in time. */
const MOST = 50;
/** So many that were spoken of in a workspace, looked for in so many pages of a chat. */
const SPOKEN = 8, PAGES = 10;
const ORDER: readonly Pull["state"][] = ["failing", "changes", "pending", "open", "draft", "merged", "closed"];
const ADDRESS = /https:\/\/github\.com\/([A-Za-z0-9][\w.-]{0,99})\/([A-Za-z0-9][\w.-]{0,99})\/pull\/([1-9]\d{0,8})(?![\w-])/g;

/** What opens a pull request prints its address, which often stands nowhere else. All that a tool did is read only where its line tells of one. */
const OPENS = /\bgh pr create\b/, TELLS = /\bgh pr\b|\bPRs?\b|pull request/i;

// a check that was cancelled fails the state only where the checks are asked for too
const FIELDS = "number url title state isDraft isCrossRepository reviewDecision commits(last:1){nodes{commit{statusCheckRollup{state contexts(first:1){totalCount}}}}}";
const Asked = z.object({
  number: z.number(), url: z.string(), title: z.string(), state: z.string(), isDraft: z.boolean(), isCrossRepository: z.boolean(), reviewDecision: z.nullish(z.string()),
  commits: z.object({ nodes: z.array(z.object({ commit: z.object({ statusCheckRollup: z.nullish(z.object({ state: z.string() })) }) })) }),
});
const OfBranches = z.object({ data: z.object({ repository: z.record(z.string(), z.object({ nodes: z.array(Asked) })) }) });
/** Of what is gone or not to be seen there is a null, and an error beside it. */
const Spoken = z.object({ data: z.record(z.string(), z.nullable(z.record(z.string(), z.nullable(Asked)))) });

/**
 * The pull requests of each workspace: those of its branch, and those its agents spoke of, as work on `main` has no
 * branch that leads to one. Asked with the `gh` that this PC is signed in with: once a minute, once for all branches of a
 * repository. Nobody waits for it: `place` tells what is known by now.
 */
export class Pulls {
  /** By repository, the pull requests by branch, and when to ask again. */
  #repos = new Map<string, { branches: readonly string[]; pulls: Map<string, Pull[]>; next: number }>();
  /** By workspace, those that were spoken of there. */
  #spoken = { next: 0, of: new Map<string, Pull[]>() };
  /** By pane, the addresses that were found in its chat, newest first, how its terminal stood then, and how far its record was read. */
  #found = new Map<string, { mark: string; record: string | undefined; after: string | null; addresses: readonly string[] }>();

  constructor(private readonly chats: { find(pane: string): Promise<Pick<Awaited<ReturnType<Chats["find"]>>, "chat">> }, private readonly gh: readonly string[] = ["gh"]) {}

  /** `marks`: by pane, what changes with its terminal. */
  place(workspaces: readonly Workspace[], marks: ReadonlyMap<string, string>): Workspace[] {
    const repos = new Map<string, { folder: string; branches: Set<string> }>();
    for (const { repo, folder, branch } of workspaces) if (repo && folder && branch) {
      const { branches } = repos.get(repo.id) ?? repos.set(repo.id, { folder, branches: new Set() }).get(repo.id)!;
      branches.add(branch);
    }
    for (const id of this.#repos.keys()) if (!repos.has(id)) this.#repos.delete(id);
    for (const [id, { folder, branches }] of repos) {
      const before = this.#repos.get(id), names = [...branches];
      if (before && before.next > Date.now() && names.every((name) => before.branches.includes(name))) continue;
      const now = { branches: names, pulls: before?.pulls ?? new Map<string, Pull[]>(), next: Date.now() + FRESH_MS };
      this.#repos.set(id, now);
      void this.#ofBranches(folder, names).then((pulls) => { now.pulls = pulls; }, () => { now.next = Date.now() + WITHOUT_MS; });
    }
    if (this.#spoken.next <= Date.now()) {
      this.#spoken.next = Date.now() + FRESH_MS;
      void this.#ofChats(workspaces, marks).then((of) => { this.#spoken.of = of; }, () => { this.#spoken.next = Date.now() + WITHOUT_MS; });
    }
    return workspaces.map((workspace) => {
      const { id, repo, branch } = workspace, all = [...repo && branch ? this.#repos.get(repo.id)?.pulls.get(branch) ?? [] : [], ...this.#spoken.of.get(id) ?? []];
      const pulls = [...new Map(all.map((pull) => [pull.url, pull])).values()].sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || b.number - a.number);
      return pulls.length > 0 ? { ...workspace, pulls } : workspace;
    });
  }

  async #ofBranches(folder: string, all: readonly string[]): Promise<Map<string, Pull[]>> {
    const branches = all.slice(0, MOST), rest = all.slice(MOST);
    // a name stands in the question as a JSON text, which is one of GraphQL too
    const parts = branches.map((name, i) => `b${i}:pullRequests(headRefName:${JSON.stringify(name)},last:5){nodes{${FIELDS}}}`);
    const { repository } = OfBranches.parse(await this.#ask(`query($owner:String!,$name:String!){repository(owner:$owner,name:$name){${parts.join(" ")}}}`, folder, "-F", "owner={owner}", "-F", "name={repo}")).data;
    return new Map([...rest.length ? await this.#ofBranches(folder, rest) : [], ...branches.map((name, i) =>
      // somebody else's fork may have a branch of the same name
      [name, (repository[`b${i}`]?.nodes ?? []).filter(({ isCrossRepository }) => !isCrossRepository).flatMap(told)] as const)]);
  }

  async #ofChats(workspaces: readonly Workspace[], marks: ReadonlyMap<string, string>): Promise<Map<string, Pull[]>> {
    const spoken = new Map<string, string[]>(), panes = new Set(workspaces.flatMap(({ panes }) => panes));
    for (const pane of this.#found.keys()) if (!panes.has(pane)) this.#found.delete(pane);
    for (const { id, panes } of workspaces) {
      const all: string[] = [];
      // one after the other: nobody waits for it, and it must not hold up what somebody waits for
      for (const pane of panes) all.push(...await this.#addressesIn(pane, marks.get(pane)).catch(() => []));
      if (all.length > 0) spoken.set(id, [...new Set(all)].slice(0, SPOKEN));
    }
    const repos = new Map<string, Set<string>>();
    for (const address of new Set([...spoken.values()].flat())) {
      const [, , , owner, name, , number] = address.split("/"), repo = `owner:"${owner}",name:"${name}"`;
      (repos.get(repo) ?? repos.set(repo, new Set()).get(repo)!).add(number!);
    }
    if (repos.size === 0) return new Map();
    const parts = [...repos].map(([repo, numbers], i) => `r${i}:repository(${repo}){${[...numbers].map((number) => `p${number}:pullRequest(number:${number}){${FIELDS}}`).join(" ")}}`);
    const { data } = Spoken.parse(await this.#ask(`{${parts.join(" ")}}`));
    const names = [...repos.keys()], known = (address: string): Pull[] => {
      const [, , , owner, name, , number] = address.split("/"), pull = data[`r${names.indexOf(`owner:"${owner}",name:"${name}"`)}`]?.[`p${number}`];
      return pull ? told(pull) : [];
    };
    return new Map([...spoken].map(([id, addresses]) => [id, addresses.flatMap(known)]));
  }

  /** What the pane's agent and its person wrote last is looked through, and what the commands printed that opened one. */
  async #addressesIn(pane: string, mark: string | undefined): Promise<readonly string[]> {
    if (mark === undefined) return [];
    const before = this.#found.get(pane);
    if (before?.mark === mark) return before.addresses;
    const { chat } = await this.chats.find(pane), found = new Set<string>();
    const look = async (entries: readonly Entry[]): Promise<void> => {
      for (const entry of entries.toReversed()) {
        const ran = entry.type === "tool" && entry.detail && TELLS.test(entry.summary) ? await chat!.records.detail(chat!.record, entry.id) ?? "" : "";
        const text = entry.type === "text" || entry.type === "user" ? entry.text : OPENS.test(ran) ? ran : "";
        for (const [address] of [...text.matchAll(ADDRESS)].reverse()) found.add(address);
      }
    };
    const since = chat && before?.record === chat.record && before.after !== null ? await chat.records.read(chat.record, { after: before.after }) : null;
    let after = since?.after ?? null;
    if (since) await look(since.entries);
    else for (let page = 0, at: string | null = null; chat && page < PAGES && found.size < SPOKEN && (page === 0 || at !== null); page++) {
      const stretch: Stretch | null = await chat.records.read(chat.record, at === null ? {} : { before: at });
      if (page === 0) after = stretch?.after ?? null;
      await look(stretch?.entries ?? []);
      at = stretch?.before ?? null;
      // whoever waits for something else goes first
      await Bun.sleep(5);
    }
    const addresses = [...new Set([...found, ...since ? before!.addresses : []])].slice(0, SPOKEN);
    this.#found.set(pane, { mark, record: chat?.record, after, addresses });
    return addresses;
  }

  async #ask(query: string, folder?: string, ...more: string[]): Promise<unknown> {
    const run = Bun.spawn([...this.gh, "api", "graphql", ...more, "-f", `query=${query}`], {
      ...folder === undefined ? {} : { cwd: folder }, stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 20_000, killSignal: "SIGKILL",
      env: { ...process.env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1", GIT_TERMINAL_PROMPT: "0" },
    });
    return new Response(run.stdout).json();
  }
}

const told = (asked: z.infer<typeof Asked>): Pull[] => asked.url.startsWith("https://") ? [{ number: asked.number, url: asked.url, title: asked.title, state: stateOf(asked) }] : [];
function stateOf({ state, isDraft, reviewDecision, commits }: z.infer<typeof Asked>): Pull["state"] {
  if (state !== "OPEN") return state === "MERGED" ? "merged" : "closed";
  if (isDraft) return "draft";
  const checks = commits.nodes.at(-1)?.commit.statusCheckRollup?.state;
  if (checks === "FAILURE" || checks === "ERROR") return "failing";
  if (reviewDecision === "CHANGES_REQUESTED") return "changes";
  return checks === "PENDING" || checks === "EXPECTED" ? "pending" : "open";
}
