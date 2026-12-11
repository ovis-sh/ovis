import { describe, expect, it } from "bun:test";
import { flaggedBySuite } from "./ci-flakes.ts";

/** GitHub refuses a query that asks for more nodes than this; the one that failed asked for 20 x 100 x (1 + 15). */
const NODE_LIMIT = 2_000;
const FLAKY = { title: "Flaky browser script: scripts/x-regression.ts" };
const OTHER = { title: "Node.js 20 actions are deprecated" };

interface FakeRun { readonly databaseId: number; readonly annotations: readonly { title: string }[] }

/** The nodes a query asks for: each connection's `first:` (or `ids:` list) times the nodes of the connections around it. */
function requestedNodes(query: string, variables: ReadonlyMap<string, string[]>): number {
  let total = 0;
  let pending = 1;
  const scale = [1];
  for (const token of query.matchAll(/\w+\s*\(([^)]*)\)|[{}]/g)) {
    if (token[0] === "{") scale.push(scale.at(-1)! * pending);
    if (token[0] === "{" || token[0] === "}") {
      if (token[0] === "}") scale.pop();
      pending = 1;
      continue;
    }
    const first = /\bfirst:\s*(\d+)/.exec(token[1]!)?.[1];
    const ids = /\bids:\s*\$(\w+)/.exec(token[1]!)?.[1];
    pending = first !== undefined ? Number(first) : ids !== undefined ? variables.get(ids)?.length ?? 0 : 1;
    if (first !== undefined || ids !== undefined) total += scale.at(-1)! * pending;
  }
  return total;
}

/** `gh api graphql` against check suites held in memory: a query over NODE_LIMIT fails as GitHub's does, others get cursor pages. */
function fakeGraphql(suites: ReadonlyMap<string, readonly FakeRun[]>) {
  const asked: number[] = [];
  const api = async (args: string[]): Promise<string> => {
    expect(args.slice(0, 2)).toEqual(["api", "graphql"]);
    const variables = new Map<string, string[]>();
    let query = "";
    for (let index = 2; index < args.length; index += 2) {
      expect(args[index]).toBe("-f");
      const [, key, value] = /^([^=]+?)(?:\[\])?=(.*)$/s.exec(args[index + 1]!)!;
      if (key === "query") query = value!;
      else variables.set(key!, [...variables.get(key!) ?? [], value!]);
    }
    const nodes = requestedNodes(query, variables);
    asked.push(nodes);
    if (nodes > NODE_LIMIT) throw new Error("GraphQL: Resource limits for this query exceeded.");
    const data: Record<string, unknown> = {};
    for (const [, alias, id, first, after, annotations] of query.matchAll(/(\w+): node\(id: \$(\w+)\) \{ \.\.\. on CheckSuite \{ checkRuns\(first: (\d+), after: \$(\w+)[^)]*\) \{ pageInfo \{ hasNextPage endCursor \} nodes \{ databaseId annotations\(first: (\d+)\)/g)) {
      const runs = suites.get(variables.get(id!)![0]!);
      if (runs === undefined) { data[alias!] = null; continue; }
      const start = Number(variables.get(after!)?.[0]?.replace("cursor:", "") ?? 0);
      const page = runs.slice(start, start + Number(first));
      data[alias!] = {
        checkRuns: {
          pageInfo: { hasNextPage: start + page.length < runs.length, endCursor: page.length > 0 ? `cursor:${start + page.length}` : null },
          nodes: page.map((run) => ({ databaseId: run.databaseId, annotations: { totalCount: run.annotations.length, nodes: run.annotations.slice(0, Number(annotations)) } })),
        },
      };
    }
    return JSON.stringify({ data });
  };
  return { api, asked };
}

const runs = (from: number, count: number, flaky: ReadonlySet<number> = new Set()): FakeRun[] =>
  Array.from({ length: count }, (_, index) => ({ databaseId: from + index, annotations: flaky.has(from + index) ? [OTHER, FLAKY] : [OTHER] }));

describe("flaggedBySuite", () => {
  it("pages through every check suite's check runs in queries GitHub's node limit lets through", async () => {
    const suites = new Map<string, readonly FakeRun[]>([
      // more check runs than one page holds (and more than the 100 one query used to read), a warning on the last page
      ["S_big", runs(1_000, 130, new Set([1_001, 1_129]))],
      ["S_small", runs(2_000, 3, new Set([2_002]))],
      // more annotations than a page reads and no warning among them: left to REST
      ["S_crowded", [{ databaseId: 3_000, annotations: Array.from({ length: 40 }, () => OTHER) }, ...runs(3_001, 2)]],
      ["S_clean", runs(4_000, 5)],
      ["S_more", runs(5_000, 30, new Set([5_029]))],
      ["S_last", runs(6_000, 1, new Set([6_000]))],
    ]);
    const { api, asked } = fakeGraphql(suites);
    const flagged = await flaggedBySuite([...suites.keys(), "S_gone"], api);

    const expected = new Map<number, boolean>();
    for (const [suite, list] of suites) {
      for (const run of list) if (!(suite === "S_crowded" && run.databaseId === 3_000)) expected.set(run.databaseId, run.annotations.includes(FLAKY));
    }
    expect([...flagged].sort(([a], [b]) => a - b)).toEqual([...expected].sort(([a], [b]) => a - b));
    expect(asked.length).toBeGreaterThan(1);
    expect(Math.max(...asked)).toBeLessThanOrEqual(NODE_LIMIT);
  });

  it("asks nothing for no check suites", async () => {
    const { api, asked } = fakeGraphql(new Map());
    expect(await flaggedBySuite([], api)).toEqual(new Map());
    expect(asked).toEqual([]);
  });
});
