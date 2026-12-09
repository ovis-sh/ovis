import { existsSync } from "node:fs";
import { join, posix } from "node:path";
import ts from "typescript-api";
import { FILE_LAYER, FOLDERS, LAYERS, PENDING, TOP_LEVEL, type Layer } from "../server/layers.ts";
import { files, isTestCode, read, relativeImports, repo } from "./source-scan.ts";

/** The server's own code: a test, and what only tests load, may set up any layer. */
export const serverCode = (): string[] => files("server/**/*.ts").filter((file) => !isTestCode(file));

/** The layer of a folder under server/ ("" for the top level), or null when no row claims it. */
export function folderLayer(folder: string, folders: Record<string, Layer> = FOLDERS): Layer | null {
  // the top level's row is for the files at the top level alone, never a fallback for an unclaimed folder
  if (folder === "") return folders[""] ?? null;
  for (let at = folder; at !== "."; at = posix.dirname(at)) {
    const layer = folders[at];
    if (layer !== undefined) return layer;
  }
  return null;
}

/** The layer of a server file by its folder, or by the folder PENDING sends it to. */
export function layerOf(file: string): Layer | null {
  const path = file.replace(/^server\//, "");
  return FILE_LAYER[path] ?? folderLayer(PENDING[path] ?? posix.dirname(path).replace(/^\.$/, ""));
}

export interface WrongWay { from: string; to: string; line: number; fromLayer: Layer; toLayer: Layer; typeOnly: boolean }

const rank = (layer: Layer): number => LAYERS.indexOf(layer);

/** Every import of the server's code that reaches a higher layer than its own, a type-only one too: it is knowledge of that layer all the same. */
export function wrongWay(code: readonly string[] = serverCode(), source: (file: string) => string = read): WrongWay[] {
  const own = new Set(code);
  const higher = (from: Layer, target: string): { to: string; toLayer: Layer } | null => {
    const to = own.has(target) ? target : own.has(`${target}.ts`) ? `${target}.ts` : null;
    const toLayer = to === null ? null : layerOf(to);
    return to === null || toLayer === null || rank(toLayer) <= rank(from) ? null : { to, toLayer };
  };
  const found: WrongWay[] = [];
  for (const from of code) {
    const fromLayer = layerOf(from);
    if (fromLayer === null) continue;
    const text = source(from);
    // TypeScript's import scanner finds the same imports as a full parse in a quarter of the time; the parse then
    // gives the lines and the types of the few files it flags
    const targets = ts.preProcessFile(text, true, true).importedFiles.filter(({ fileName }) => fileName.startsWith("."))
      .map(({ fileName }) => posix.normalize(posix.join(posix.dirname(from), fileName.replace(/\?.*$/, ""))));
    if (!targets.some((target) => higher(fromLayer, target) !== null)) continue;
    for (const { target, line, typeOnly, typeExpression } of relativeImports(from, text)) {
      const edge = higher(fromLayer, target);
      if (edge !== null) found.push({ from, ...edge, line, fromLayer, typeOnly: typeOnly || typeExpression });
    }
  }
  return found;
}

export const say = (edge: WrongWay): string =>
  `${edge.from}:${edge.line} (${edge.fromLayer}) imports ${edge.to} (${edge.toLayer})${edge.typeOnly ? ", a type" : ""}`;

/** What to do about a wrong-way import, said once above the list. */
export const INSTEAD = `A server file imports its own layer or a lower one (${LAYERS.join(" < ")}; server/layers.ts says what each is). For each line below, do one of these:
  - move the function, constant or type it needs down into the importing file's layer (or lower), and import it from there on both sides;
  - or let the higher layer hand it in: take it as a parameter or an option where the higher file calls or builds this one;
  - or, when the importing file really needs that layer, it is in the wrong folder: move it up with \`bun scripts/server-move.ts\`.
Never add to scripts/ratchets/layer-violations.json, and never re-export through a third file.`;

/** Files of the server no layer claims, a file at the top level that is no entry, and rows of the tables that name nothing. */
export function unplaced(code: readonly string[] = serverCode(), exists: (file: string) => boolean = (file) => existsSync(join(repo, file))): string[] {
  const problems: string[] = [];
  const top = new Set(TOP_LEVEL);
  for (const file of code) {
    const path = file.replace(/^server\//, "");
    if (layerOf(file) === null) problems.push(`${file}: no layer claims its folder. Add the folder to FOLDERS in server/layers.ts with its layer, or move the file into a folder that has one.`);
    else if (!path.includes("/") && PENDING[path] === undefined && !top.has(path)) problems.push(`${file}: the top level of server/ holds entries only (${TOP_LEVEL.join(", ")}). Put this file in the folder of its layer, the highest layer it imports from (server/layers.ts says what each is).`);
  }
  for (const [path, folder] of Object.entries(PENDING)) {
    if (!exists(`server/${path}`)) problems.push(`server/layers.ts PENDING names ${path}, which is not there: delete the row (scripts/server-move.ts does when it moves a file).`);
    if (folderLayer(folder) === null) problems.push(`server/layers.ts PENDING sends ${path} to ${folder}/, a folder no layer claims.`);
  }
  for (const path of Object.keys(FILE_LAYER)) {
    if (!/^(?:relay|account)\//.test(path)) problems.push(`server/layers.ts FILE_LAYER names ${path}: only files of relay/ and account/ are placed one by one. Move the file to its layer's folder instead.`);
    if (!exists(`server/${path}`)) problems.push(`server/layers.ts FILE_LAYER names ${path}, which is not there: delete the row.`);
  }
  const targets = Object.values(PENDING);
  for (const folder of Object.keys(FOLDERS)) {
    if (folder !== "" && !code.some((file) => file.startsWith(`server/${folder}/`)) && !targets.some((to) => to === folder || to.startsWith(`${folder}/`)))
      problems.push(`server/layers.ts FOLDERS names ${folder}/, which holds no code and is no PENDING target: delete the row.`);
  }
  for (const name of TOP_LEVEL) {
    if (!exists(`server/${name}`) && !Object.entries(PENDING).some(([path, to]) => to === "" && posix.basename(path) === name)) problems.push(`server/layers.ts TOP_LEVEL names ${name}, which is not at server/'s top and is not on its way there: delete the row.`);
  }
  return problems;
}
