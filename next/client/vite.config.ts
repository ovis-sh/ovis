import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { ONE_SIDED } from "./one-sided.ts";

/** Light from the first picture on, where followTheme in settings.ts and own-theme.ts will say so: the page is dark until the entry is here. The browser waits for this as it does for the style. */
const LIGHT = `{
  const kept = (name) => { try { return JSON.parse(localStorage["ovis:" + name]) || {}; } catch { return {}; } };
  const all = kept("settings"), old = all.palette && !all.theme && !all.darkTheme && !all.lightTheme;
  const side = old || all.theme === "dark" || (all.theme !== "light" && matchMedia("(prefers-color-scheme: dark)").matches) ? "dark" : "light";
  const own = kept("custom-themes")[side], row = kept("custom-theme-rows")[side], name = kept("themes")[side + "Theme"] || all[side + "Theme"] || all.palette;
  if ((own && row && row.id === "custom:" + own ? row.mode : ${JSON.stringify(ONE_SIDED)}[name] || side) === "light") document.documentElement.dataset.theme = "light";
}\n`;
/**
 * What draws a chat or a terminal is no part of the entry. A page that opens at one asks for it by itself, beside the
 * entry: a question is not to wait for one after the other. The page names those files, so public/sw.js keeps them with
 * it, and a script asks for them, a file of its own because a PC lets no other run (`script-src` in
 * apps/host/routes/static.ts). It is not `async`: Safari runs such a one only after the entry. It takes the others out:
 * Vite asks for no part ahead that a link names already, and the first tap on a terminal would wait for one of them
 * after the other.
 */
const EARLY = `const at = /\\/pane\\/[^/]+(\\/terminal)?$/.exec(location.pathname + location.hash), face = at && (at[1] ? "terminal" : "chat");
for (const link of document.querySelectorAll("link[rel~=chat], link[rel~=terminal]")) if (link.relList.contains(face)) link.rel = "modulepreload"; else link.remove();
`;
let base = "";
const facesEarly: Plugin = {
  name: "next-faces-early", apply: "build",
  // the hosted shell and the phone apps have it elsewhere (scripts/next-shell-build.ts)
  configResolved(config) { base = config.base; },
  buildStart() { this.emitFile({ type: "asset", name: "early.js", source: LIGHT + EARLY }); },
  transformIndexHtml: { order: "post", handler(html, { bundle }) {
    const files = Object.values(bundle!), early = files.find((file) => file.type === "asset" && file.names.includes("early.js"))!;
    const faces = ["chat", "terminal"].map((name) => {
      const face = files.filter((file) => file.type === "chunk").find(({ facadeModuleId }) => facadeModuleId?.endsWith(`/next/client/${name}/face.tsx`));
      if (!face) throw new Error(`next/client/${name}/face.tsx is no part of its own any more`);
      return { name, parts: [face.fileName, ...face.imports] };
    });
    // a file that both need stands there once: public/sw.js keeps none of a page that names one twice
    const links = [...new Set(faces.flatMap(({ parts }) => parts))].filter((file) => !html.includes(file))
      .map((file) => ({ tag: "link", attrs: { rel: faces.filter(({ parts }) => parts.includes(file)).map(({ name }) => name).join(" "), href: `${base}${file}` } }));
    return [...links, { tag: "script", attrs: { src: `${base}${early.fileName}` } }].map((tag) => ({ ...tag, injectTo: "head-prepend" as const }));
  } },
};

/**
 * The new client, built into the old one's folder and served by the same host at /next. `bun --bun vite next/client`
 * shows it while it is written, on the terminals of the Ovis that runs on this PC (OVIS_URL names another).
 */
export default defineConfig({
  root: import.meta.dirname,
  base: "/next/",
  plugins: [tailwindcss(), react(), facesEarly],
  // the sign-in to an account again is the old host's
  server: { proxy: Object.fromEntries(["/v1", "/api/usage/login"].map((path) => [path, { target: process.env["OVIS_URL"] ?? "http://localhost:7317", changeOrigin: false, ws: true }])) },
  // the phones the apps run on today
  build: { outDir: "../../dist/next", emptyOutDir: true, target: ["es2020", "edge88", "firefox78", "chrome87", "safari14"] },
});
