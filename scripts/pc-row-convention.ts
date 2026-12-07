import { join, relative } from "node:path";
import ts from "typescript-api";
import { files, repo } from "./source-scan.ts";

// The connection line formats its own LineState; the reason formatter translates an already-built PcReach.
// Neither exception permits inspecting a PcStatus, even inside those files.
const READERS = new Map<string, string | null>([
  ["src/lib/relay/pcStatus.ts", null],
  ["src/components/ConnectionLine.tsx", "src/components/ConnectionLine.tsx"],
  ["src/lib/relay/pcReachability.ts", "src/components/relayPcState.tsx"],
]);
const FIELDS = new Set(["kind", "reason", "previous"]);
const GATES = new Set(["pcReachability", "pcOpenability", "accountOpenablePcs", "accountOtherRows"]);

/** Inspect the read, not how its result gets compared: this also covers switches, includes and destructuring. */
export function pcRowOffenders(components = files("src/components/**/*.{ts,tsx}").filter((file) => !file.includes(".test.")).map((file) => file.replaceAll("\\", "/")), sourceRoot = repo): string[] {
  const program = ts.createProgram(components.map((file) => join(sourceRoot, file)), {
    target: ts.ScriptTarget.Latest, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.ReactJSX, strict: true, noEmit: true, skipLibCheck: true,
  });
  const checker = program.getTypeChecker();
  const owner = (decl: ts.Declaration) => relative(repo, decl.getSourceFile().fileName).replaceAll("\\", "/");
  const machineStateType = (symbol: ts.Symbol | undefined): boolean => {
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    return symbol?.name === "MachineState" && symbol.declarations?.some(decl => owner(decl) === "shared/machines.ts") === true;
  };
  const offenders: string[] = [];
  for (const file of components) {
    const source = program.getSourceFile(join(sourceRoot, file));
    if (!source) throw new Error(`Missing component source: ${file}`);
    const report = (node: ts.Node) => {
      const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
      offenders.push(`${file}:${line + 1}: ${node.getText(source)}`);
    };
    const field = (receiver: ts.Node, name: string, node: ts.Node) => {
      // Includes a gate taken from a namespace or destructured under another name.
      if (GATES.has(name)) { report(node); return; }
      if (name !== "state" && !FIELDS.has(name)) return;
      const type = checker.getNonNullableType(checker.getTypeAtLocation(receiver));
      const forbidden = (type.isUnion() ? type.types : [type]).some((part) => part.getProperty(name)?.declarations?.some((decl) => {
        const path = owner(decl);
        if (name === "state" && path === "src/lib/relay/pcSession.ts") return true;
        if (name === "state" && path === "shared/machines.ts" && ts.isInterfaceDeclaration(decl.parent) && decl.parent.name.text === "Machine") {
          // The stats retry key invalidates a fetch; it is never shown.
          if (file === "src/components/MachineStats.tsx" && ts.isTemplateSpan(node.parent) && ts.isConditionalExpression(node.parent.parent.parent)
            && ts.isVariableDeclaration(node.parent.parent.parent.parent) && node.parent.parent.parent.parent.name.getText(source) === "retryKey") return false;
          return true;
        }
        return FIELDS.has(name) && READERS.has(path) && READERS.get(path) !== file;
      }));
      if (forbidden) report(node);
    };
    function visit(node: ts.Node): void {
      if (ts.isPropertyAccessExpression(node)) field(node.expression, node.name.text, node);
      else if (ts.isElementAccessExpression(node)) {
        const key = checker.getTypeAtLocation(node.argumentExpression);
        for (const part of key.isUnion() ? key.types : [key]) if (part.isStringLiteral()) field(node.expression, part.value, node);
      } else if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
        const key = node.propertyName ?? node.name;
        if (ts.isIdentifier(key) || ts.isStringLiteralLike(key)) field(node.parent, key.text, node);
      }
      if (file !== "src/components/relayPcState.tsx" && ts.isTypeReferenceNode(node) && machineStateType(checker.getSymbolAtLocation(node.typeName))) report(node.typeName);
      if (file !== "src/components/relayPcState.tsx" && ts.isImportTypeNode(node) && node.qualifier && machineStateType(checker.getSymbolAtLocation(node.qualifier))) report(node.qualifier);
      // A generic property getter can return the same MachineState without reading a property at the call site.
      if (ts.isCallExpression(node) && machineStateType(checker.getTypeAtLocation(node).aliasSymbol)) report(node);
      if (ts.isImportSpecifier(node) && !node.isTypeOnly && !node.parent.parent.isTypeOnly && GATES.has((node.propertyName ?? node.name).text)) report(node);
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && GATES.has(node.expression.text)) report(node.expression);
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  return offenders;
}
