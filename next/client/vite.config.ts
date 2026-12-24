import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/**
 * The new client, built into the old one's folder and served by the same host at /next. `bun --bun vite next/client`
 * shows it while it is written, on the terminals of the Ovis that runs on this PC (OVIS_URL names another).
 */
export default defineConfig({
  root: import.meta.dirname,
  base: "/next/",
  plugins: [tailwindcss(), react()],
  // the sign-in to an account again is the old host's
  server: { proxy: Object.fromEntries(["/v1", "/api/usage/login"].map((path) => [path, { target: process.env["OVIS_URL"] ?? "http://localhost:7317", changeOrigin: false, ws: true }])) },
  // the phones the apps run on today
  build: { outDir: "../../dist/next", emptyOutDir: true, target: ["es2020", "edge88", "firefox78", "chrome87", "safari14"] },
});
