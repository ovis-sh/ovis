import { describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { isTestCode, read, relativeImports, repo, SOURCE_EXTENSIONS } from "./source-scan.ts";

/**
 * The workspace graph: each workspace's package.json lists the workspaces it may import ("@ovis/<name>": "workspace:*"),
 * and scripts/ratchets/workspace-dag.json says which packages are leaves and which app-to-app imports the composition
 * root may make. Packages never import apps, leaves import only leaves, apps import apps only through those paths, the
 * graph has no cycle, every import into another workspace is declared, and every workspace is MIT.
 */
const DAG = "scripts/ratchets/workspace-dag.json";

interface Workspace { dir: string; name: string; license: unknown; deps: string[] }
interface Graph {
  workspaces: Workspace[];
  leaves: string[];
  /** importer app -> imported app -> globs of the imported app's paths it may import */
  appImports: Record<string, Record<string, string[]>>;
  /** every import of a non-test file inside a workspace: the file, its line, and the repository path it names */
  imports: { file: string; line: number; target: string }[];
}

const isApp = (dir: string): boolean => dir.startsWith("apps/");

function workspaceProblems(graph: Graph): string[] {
  const problems: string[] = [];
  const byDir = new Map(graph.workspaces.map((workspace) => [workspace.dir, workspace]));
  const leaves = new Set(graph.leaves);
  for (const workspace of graph.workspaces) {
    if (workspace.license !== "MIT") problems.push(`${workspace.dir}/package.json declares license ${JSON.stringify(workspace.license)}: every workspace of Ovis is "MIT".`);
    if (workspace.name !== `@ovis/${workspace.dir.split("/")[1]}`) problems.push(`${workspace.dir}/package.json is named ${workspace.name}: name it @ovis/${workspace.dir.split("/")[1]}.`);
    for (const dep of workspace.deps) {
      if (!byDir.has(dep)) problems.push(`${workspace.dir}/package.json depends on ${dep}, which is no workspace of the root package.json.`);
      else if (!isApp(workspace.dir) && isApp(dep)) problems.push(`${workspace.dir} depends on ${dep}: a package never imports an app. Move what it needs into a package both can import.`);
      else if (leaves.has(workspace.dir) && !leaves.has(dep)) problems.push(`${workspace.dir} is a leaf package and depends on ${dep}, which is not a leaf: a leaf imports only leaves (${DAG}). Move what it needs into a leaf, or make it no leaf if the overhaul plan says so.`);
      else if (isApp(workspace.dir) && isApp(dep) && graph.appImports[workspace.dir]?.[dep] === undefined) problems.push(`${workspace.dir} depends on the app ${dep}: apps import packages, not each other; only the pairs in ${DAG} "appImports" may. Move the shared code into a package.`);
    }
  }
  const state = new Map<string, "open" | "done">();
  const visit = (dir: string, path: string[]): void => {
    if (state.get(dir) === "done") return;
    if (state.get(dir) === "open") { problems.push(`The workspaces depend on each other in a cycle: ${[...path.slice(path.indexOf(dir)), dir].join(" -> ")}.`); return; }
    state.set(dir, "open");
    for (const dep of byDir.get(dir)?.deps ?? []) visit(dep, [...path, dir]);
    state.set(dir, "done");
  };
  for (const workspace of graph.workspaces) visit(workspace.dir, []);
  // imports: the workspace a path lies in is the longest workspace folder it starts with
  const dirs = [...byDir.keys()].sort((a, b) => b.length - a.length);
  const workspaceOf = (path: string): string | undefined => dirs.find((dir) => path.startsWith(`${dir}/`));
  for (const { file, line, target } of graph.imports) {
    const from = workspaceOf(file);
    const to = workspaceOf(target);
    if (from === undefined || to === undefined || from === to) continue;
    const importer = byDir.get(from)!;
    if (!importer.deps.includes(to)) {
      problems.push(`${file}:${line} imports ${target} from ${to}, which ${from}/package.json does not list: add "${byDir.get(to)!.name}": "workspace:*" there if the graph allows it (packages never import apps, leaves import only leaves), else move the code into a package ${from} may import.`);
    } else if (isApp(from) && isApp(to)) {
      const globs = graph.appImports[from]?.[to] ?? [];
      const inside = target.slice(to.length + 1);
      if (!globs.some((glob) => new Bun.Glob(glob).match(inside))) problems.push(`${file}:${line} imports ${target}, outside what ${from} may import from ${to} (${globs.join(", ")} in ${DAG}). Move the code into a package, or take it through a path the list allows.`);
    }
  }
  return problems;
}

function realGraph(): Graph {
  const root = JSON.parse(read("package.json")) as { workspaces: string[] };
  const manifests = root.workspaces.map((dir) => ({ dir, json: JSON.parse(read(`${dir}/package.json`)) as { name: string; license?: unknown; dependencies?: Record<string, string> } }));
  const dirOf = new Map(manifests.map(({ dir, json }) => [json.name, dir]));
  const workspaces = manifests.map(({ dir, json }) => ({
    dir, name: json.name, license: json.license,
    deps: Object.keys(json.dependencies ?? {}).filter((dep) => dep.startsWith("@ovis/")).map((dep) => dirOf.get(dep) ?? dep),
  }));
  const extensions = SOURCE_EXTENSIONS.map((ext) => ext.slice(1)).join(",");
  const code = root.workspaces.flatMap((dir) => [...new Bun.Glob(`${dir}/**/*.{${extensions}}`).scanSync({ cwd: repo })])
    .filter((file) => !file.split("/").includes("node_modules") && !isTestCode(file)).sort();
  const imports = code.flatMap((file) => relativeImports(file, read(file)).map(({ line, target }) => ({ file, line, target })));
  const dag = JSON.parse(read(DAG)) as Pick<Graph, "leaves" | "appImports">;
  return { workspaces, imports, ...dag };
}

describe("the workspace graph", () => {
  it("lists every workspace with a manifest", () => {
    const root = JSON.parse(read("package.json")) as { workspaces: string[] };
    expect(root.workspaces.filter((dir) => !existsSync(join(repo, dir, "package.json")))).toEqual([]);
  });

  it("holds on this tree", () => {
    expect(workspaceProblems(realGraph())).toEqual([]);
  });

  describe("planted", () => {
    const ws = (dir: string, deps: string[] = []): Workspace => ({ dir, name: `@ovis/${dir.split("/")[1]}`, license: "MIT", deps });
    const clean = (): Graph => ({
      workspaces: [ws("packages/crypto"), ws("packages/protocol", ["packages/crypto"]), ws("packages/mux", ["packages/protocol"]), ws("apps/host", ["packages/mux"]), ws("apps/web"), ws("apps/cli", ["apps/host", "apps/web"])],
      leaves: ["packages/crypto"],
      appImports: { "apps/cli": { "apps/host": ["**"], "apps/web": ["src/lib/account/**"] } },
      imports: [
        { file: "apps/host/a.ts", line: 1, target: "packages/mux/m.ts" },
        { file: "apps/cli/main.ts", line: 2, target: "apps/web/src/lib/account/service.ts" },
        { file: "packages/protocol/p.ts", line: 3, target: "packages/protocol/q.ts" },
      ],
    });

    it("passes the clean graph it plants into", () => {
      expect(workspaceProblems(clean())).toEqual([]);
    });

    it("refuses a package that imports an app", () => {
      const graph = clean();
      graph.imports.push({ file: "packages/protocol/p.ts", line: 4, target: "apps/host/routes.ts" });
      expect(workspaceProblems(graph)).toEqual([
        "packages/protocol/p.ts:4 imports apps/host/routes.ts from apps/host, which packages/protocol/package.json does not list: add \"@ovis/host\": \"workspace:*\" there if the graph allows it (packages never import apps, leaves import only leaves), else move the code into a package packages/protocol may import.",
      ]);
      graph.workspaces[1]!.deps.push("apps/host");
      expect(workspaceProblems(graph)[0]).toBe("packages/protocol depends on apps/host: a package never imports an app. Move what it needs into a package both can import.");
    });

    it("refuses a leaf that imports a mid-tier package", () => {
      const graph = clean();
      graph.workspaces[0]!.deps.push("packages/mux");
      graph.imports.push({ file: "packages/crypto/c.ts", line: 7, target: "packages/mux/m.ts" });
      expect(workspaceProblems(graph)).toEqual([
        "packages/crypto is a leaf package and depends on packages/mux, which is not a leaf: a leaf imports only leaves (scripts/ratchets/workspace-dag.json). Move what it needs into a leaf, or make it no leaf if the overhaul plan says so.",
        "The workspaces depend on each other in a cycle: packages/crypto -> packages/mux -> packages/protocol -> packages/crypto.",
      ]);
    });

    it("refuses an app that imports another app outside the composition root's paths", () => {
      const graph = clean();
      graph.imports.push({ file: "apps/cli/main.ts", line: 9, target: "apps/web/src/App.tsx" });
      graph.workspaces[3]!.deps.push("apps/web");
      expect(workspaceProblems(graph)).toEqual([
        "apps/host depends on the app apps/web: apps import packages, not each other; only the pairs in scripts/ratchets/workspace-dag.json \"appImports\" may. Move the shared code into a package.",
        "apps/cli/main.ts:9 imports apps/web/src/App.tsx, outside what apps/cli may import from apps/web (src/lib/account/** in scripts/ratchets/workspace-dag.json). Move the code into a package, or take it through a path the list allows.",
      ]);
    });

    it("refuses a workspace that is not MIT or misnamed", () => {
      const graph = clean();
      graph.workspaces[1] = { ...graph.workspaces[1]!, license: "GPL-3.0-only", name: "protocol" };
      expect(workspaceProblems(graph)).toEqual([
        "packages/protocol/package.json declares license \"GPL-3.0-only\": every workspace of Ovis is \"MIT\".",
        "packages/protocol/package.json is named protocol: name it @ovis/protocol.",
      ]);
    });
  });
});
