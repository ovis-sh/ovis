import { join } from "node:path";

import type { FileInfo } from "../../../../packages/protocol/protocol.ts";
import { findFile } from "./file-view.ts";

/**
 * Where a project keeps its icon, best first. A site's favicon leads; then the icons frameworks
 * and app builders keep (Next.js app/, Electron's build/ and resources/, Expo and Flutter
 * assets/), then a square logo, which may be a wordmark.
 */
export const FAVICON_CANDIDATES = [
  "favicon.svg", "favicon.ico", "favicon.png",
  "apps/web/public/favicon.svg", "apps/web/public/favicon.ico", "apps/web/public/favicon.png",
  "static/favicon.svg", "static/favicon.ico", "static/favicon.png",
  "app/icon.svg", "app/icon.png", "app/favicon.ico",
  "apps/web/src/app/icon.svg", "apps/web/src/app/icon.png", "apps/web/src/app/favicon.ico",
  "apps/web/public/icon.svg", "apps/web/public/icon.png", "apps/web/public/apple-touch-icon.png",
  "icon.svg", "icon.png", "build/icon.png", "resources/icon.png", "assets/icon.png",
  "logo.svg", "logo.png", "assets/logo.svg", "assets/logo.png", "apps/web/public/logo.svg", "apps/web/public/logo.png",
  "apps/web/src/assets/logo.svg", "apps/web/src/assets/logo.png", ".github/logo.svg", ".github/logo.png",
] as const;

/**
 * The best candidate in `root` that is an image, or null. Each place is read as GET /api/fs/stat
 * reads `<root>/<place>` with no pane: `root` is absolute or `~/…`, and a relative one, with no
 * pane folder to be relative to, keeps no icon.
 */
export async function findProjectFavicon(root: string): Promise<FileInfo | null> {
  for (const candidate of FAVICON_CANDIDATES) {
    const found = await findFile(join(root, candidate), null, () => Promise.resolve(null));
    if (found !== null && "info" in found && found.info.kind === "image") return found.info;
  }
  return null;
}
