import { defineConfig, mergeConfig } from "vite";
import client from "../../next/client/vite.config.ts";

const OWN = "./main.tsx", SERVED = "../../apps/web/src/next/served-main.ts";

/** The new client as a PC serves it at /next: beside what it is by itself, it reaches the PCs of the browser it is opened in (src/next/served.ts). */
export default mergeConfig(client, defineConfig({
  // What the page starts with stays in one file. What is loaded later shares parts of it, which would else be files of their own:
  // more to load, and run before the way is handed in that they read
  build: { rolldownOptions: { output: { codeSplitting: { groups: [{ name: "index", tags: ["$initial"] }] } } } },
  plugins: [{
    name: "next-served",
    transformIndexHtml: { order: "pre", handler(html) {
      if (html.split(OWN).length !== 2) throw new Error(`next/client/index.html must name ${OWN} once`);
      return html.replace(OWN, SERVED);
    } },
  }],
}));
