import { expect, it } from "bun:test";
import ts from "typescript-api";
import type * as Herdr from "./herdr-api.generated.ts";
import type * as Ovis from "../../../../packages/protocol/runtime-api.ts";
import { read } from "../../../../scripts/source-scan.ts";

/** Whether A and B are one type, read both ways: a field added, dropped, made optional or narrowed on either side is not. */
type Same<A, B> = (<X>() => X extends A ? 1 : 2) extends (<X>() => X extends B ? 1 : 2) ? true : false;
const same = <A, B>(): Same<A, B> => true as Same<A, B>;

/**
 * Ovis's runtime types (packages/protocol/runtime-api.ts) against legacy herdr's, generated from its schema: each must
 * be what herdr sends and takes, or a herdr upgrade would be read with types that quietly disagree with it. The
 * typecheck holds each entry; the test below holds the list to every type runtime-api.ts exports.
 */
const SAME: Record<string, true> = {
  AgentInfo: same<Ovis.AgentInfo, Herdr.AgentInfo>(),
  AgentManifestInfo: same<Ovis.AgentManifestInfo, Herdr.AgentManifestInfo>(),
  AgentSessionInfo: same<Ovis.AgentSessionInfo, Herdr.AgentSessionInfo>(),
  AgentSessionRefKind: same<Ovis.AgentSessionRefKind, Herdr.AgentSessionRefKind>(),
  AgentStartParams: same<Ovis.AgentStartParams, Herdr.AgentStartParams>(),
  AgentStatus: same<Ovis.AgentStatus, Herdr.AgentStatus>(),
  AgentTarget: same<Ovis.AgentTarget, Herdr.AgentTarget>(),
  PaneInfo: same<Ovis.PaneInfo, Herdr.PaneInfo>(),
  PaneLayoutPane: same<Ovis.PaneLayoutPane, Herdr.PaneLayoutPane>(),
  PaneLayoutRect: same<Ovis.PaneLayoutRect, Herdr.PaneLayoutRect>(),
  PaneLayoutSnapshot: same<Ovis.PaneLayoutSnapshot, Herdr.PaneLayoutSnapshot>(),
  PaneLayoutSplit: same<Ovis.PaneLayoutSplit, Herdr.PaneLayoutSplit>(),
  PaneProcessInfo: same<Ovis.PaneProcessInfo, Herdr.PaneProcessInfo>(),
  PaneProcessInfoParams: same<Ovis.PaneProcessInfoParams, Herdr.PaneProcessInfoParams>(),
  PaneProcessInfoProcess: same<Ovis.PaneProcessInfoProcess, Herdr.PaneProcessInfoProcess>(),
  PaneReadResult: same<Ovis.PaneReadResult, Herdr.PaneReadResult>(),
  PaneScrollInfo: same<Ovis.PaneScrollInfo, Herdr.PaneScrollInfo>(),
  PaneSendKeysParams: same<Ovis.PaneSendKeysParams, Herdr.PaneSendKeysParams>(),
  PaneSendTextParams: same<Ovis.PaneSendTextParams, Herdr.PaneSendTextParams>(),
  ReadFormat: same<Ovis.ReadFormat, Herdr.ReadFormat>(),
  ReadSource: same<Ovis.ReadSource, Herdr.ReadSource>(),
  SessionSnapshot: same<Ovis.SessionSnapshot, Herdr.SessionSnapshot>(),
  SplitDirection: same<Ovis.SplitDirection, Herdr.SplitDirection>(),
  TabInfo: same<Ovis.TabInfo, Herdr.TabInfo>(),
  WorkspaceInfo: same<Ovis.WorkspaceInfo, Herdr.WorkspaceInfo>(),
  WorkspaceWorktreeInfo: same<Ovis.WorkspaceWorktreeInfo, Herdr.WorkspaceWorktreeInfo>(),
};

it("checks every type runtime-api.ts exports against herdr's", () => {
  const file = "packages/protocol/runtime-api.ts";
  const source = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest);
  const exported = source.statements
    .filter((statement) => (ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) && statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword))
    .map((statement) => (statement as ts.InterfaceDeclaration | ts.TypeAliasDeclaration).name.text);
  expect(Object.keys(SAME).sort()).toEqual(exported.sort());
});
