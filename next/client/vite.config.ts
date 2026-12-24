import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

/**
 * What draws a chat is no part of the entry. A page that opens at one asks for it by itself, beside the entry: a question
 * is not to wait for one after the other. The page names those files, so public/sw.js keeps them with it, and a script
 * asks for them, a file of its own because a PC lets no other run (`script-src` in apps/host/routes/static.ts).
 */
const EARLY = `if (/\\/pane\\/[^/]+$/.test(location.pathname)) for (const link of document.querySelectorAll("link[rel=chat]")) link.rel = "modulepreload";\n`;
const chatEarly: Plugin = {
  name: "next-chat-early", apply: "build",
  buildStart() { this.emitFile({ type: "asset", name: "early.js", source: EARLY }); },
  transformIndexHtml: { order: "post", handler(_, { bundle }) {
    const files = Object.values(bundle!), chunks = files.filter((file) => file.type === "chunk"), entry = chunks.find(({ isEntry }) => isEntry);
    const chat = chunks.find(({ facadeModuleId }) => facadeModuleId?.endsWith("/next/client/chat/face.tsx")), early = files.find((file) => file.type === "asset" && file.names.includes("early.js"));
    if (!entry || !chat || !early) throw new Error("next/client/chat/face.tsx is no part of its own any more");
    const names = [chat.fileName, ...chat.imports].filter((file) => file !== entry.fileName && !entry.imports.includes(file));
    return [...names.map((file) => ({ tag: "link", attrs: { rel: "chat", href: `/next/${file}` } })), { tag: "script", attrs: { async: true, src: `/next/${early.fileName}` } }].map((tag) => ({ ...tag, injectTo: "head-prepend" as const }));
  } },
};

/**
 * The new client, built into the old one's folder and served by the same host at /next. `bun --bun vite next/client`
 * shows it while it is written, on the terminals of the Ovis that runs on this PC (OVIS_URL names another).
 */
export default defineConfig({
  root: import.meta.dirname,
  base: "/next/",
  plugins: [tailwindcss(), react(), chatEarly],
  // the sign-in to an account again is the old host's
  server: { proxy: Object.fromEntries(["/v1", "/api/usage/login"].map((path) => [path, { target: process.env["OVIS_URL"] ?? "http://localhost:7317", changeOrigin: false, ws: true }])) },
  // the phones the apps run on today
  build: { outDir: "../../dist/next", emptyOutDir: true, target: ["es2020", "edge88", "firefox78", "chrome87", "safari14"] },
});
