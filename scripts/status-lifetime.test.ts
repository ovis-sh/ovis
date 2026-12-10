import { expect, it } from "bun:test";
import ts from "typescript-api";
import { HerdrLifetime } from "../apps/host/herdr-host/herdr-lifetime.ts";
import { read } from "./source-scan.ts";

// Server-wide facilities, not pane stores. A new constructor or factory is not exempt
// by default, including a helper returning a Map under a type alias.
const serverFacilities = new Set(["new HerdrLifetime", "createAlertWebhook", "preferences.subscribe", "hcMachine",
  "onChatSubmitted", "onServedStatus", "onPromptAnswering", "firstCollectorRead", "trackDesktopActivity",
  "startStatusCollector", "setInterval", "trackVerifiedOpenCodePanes"]);

function unowned(code: string): string[] {
  const source = ts.createSourceFile("status.ts", code, ts.ScriptTarget.Latest, true);
  const hub = source.statements.find((node): node is ts.FunctionDeclaration => ts.isFunctionDeclaration(node) && node.name?.text === "createStatusHub");
  if (!hub?.body) throw new Error("Missing status hub");
  const rejected: string[] = [];
  function inspect(node: ts.Node, name: string) {
    if (ts.isFunctionLike(node)) return; // per-call scratch, not hub state
    if (ts.isNewExpression(node) || ts.isCallExpression(node)) {
      const factory = node.expression.getText(source);
      if (/^lifetime\.(?:map|set|store|register)$/.test(factory)) return;
      if (factory === "Finishes" && node.arguments?.[0]?.getText(source) === "lifetime") return;
      if (serverFacilities.has((ts.isNewExpression(node) ? "new " : "") + factory)) return;
      if (name === "stopCardTimer" && ts.isParenthesizedExpression(node.expression)) return;
      rejected.push(`${name}: ${factory}`);
      return;
    }
    ts.forEachChild(node, child => inspect(child, name));
  }
  // Also inspect later assignments to a hub variable (a lazily created store).
  const names = new Set<string>();
  for (const stmt of [...source.statements, ...hub.body.statements]) if (ts.isVariableStatement(stmt)) {
    for (const decl of stmt.declarationList.declarations) {
      names.add(decl.name.getText(source));
      if (decl.initializer) inspect(decl.initializer, decl.name.getText(source));
    }
  }
  function assignments(node: ts.Node) {
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(node.left)
      && names.has(node.left.text) && ts.isNewExpression(node.right)) inspect(node.right, node.left.text);
    ts.forEachChild(node, assignments);
  }
  assignments(hub.body);
  return rejected;
}

it("registers every persistent collection and tracker allocated by the status hub", () => {
  const source = read("apps/host/core/status.ts");
  expect(unowned(source)).toEqual([]);
  expect(unowned(source.replace("lifetime.map<string, AgentStatus>()", "new Map<string, AgentStatus>()"))).toContain("lettaTitled: Map");
});

it("retires the actual store, its outstanding work and its timer exactly once per lifetime", () => {
  let identity = "a";
  const lifetime = new HerdrLifetime(() => identity);
  const retired: number[] = [];
  const timers = lifetime.set<number>(id => retired.push(id));
  const byPane = lifetime.map<string, number>();
  type Work = { value: number; finish(): void };
  let active: Work = lifetime.store(current => {
    const work = { value: 0, finish() { if (current()) work.value++; } };
    return work;
  }, next => { active = next; });
  timers.add(12); byPane.set("p", 1);
  const old = active;
  identity = "b";
  old.finish();
  expect(active).not.toBe(old);
  expect([old.value, active.value, byPane.size, timers.size, retired]).toEqual([0, 0, 0, 0, [12]]);
  active.finish();
  expect(active.value).toBe(1);
});
