import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { Plugin } from "vite";

import { PDFJS_WASM_DIR, PDFJS_WASM_FILES } from "../packages/protocol/pdfjs-assets.ts";

const library = dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));

/**
 * Copies pdf.js's image decoders into the build at PDFJS_WASM_DIR under their own names, which the
 * worker asks for (a hashed name would not be found), and serves them there from `bun run dev`.
 * `letters`: also what tells the letters of Korean, Chinese and Japanese fonts that a PDF only names, without
 * which such a page is empty (next/client/box/pdf.tsx).
 */
export function pdfjsAssets({ letters = false }: { letters?: boolean } = {}): Plugin {
  const maps = letters ? readdirSync(join(library, "cmaps")).filter((name) => name.endsWith(".bcmap")) : [];
  const files = new Map([...PDFJS_WASM_FILES.map((name) => [`${PDFJS_WASM_DIR}/${name}`, join(library, "wasm", name)] as const), ...maps.map((name) => [`assets/pdfjs-cmaps/${name}`, join(library, "cmaps", name)] as const)]);
  return {
    name: "pdfjs-assets",
    generateBundle() {
      for (const [fileName, path] of files) this.emitFile({ type: "asset", fileName, source: readFileSync(path) });
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const asked = request.url?.split("?")[0] ?? "", [name, path] = [...files].find(([name]) => asked.endsWith(`/${name}`)) ?? [];
        if (name === undefined || path === undefined) { next(); return; }
        response.setHeader("content-type", name.endsWith(".wasm") ? "application/wasm" : name.endsWith(".js") ? "text/javascript" : "application/octet-stream");
        response.end(readFileSync(path));
      });
    },
  };
}
