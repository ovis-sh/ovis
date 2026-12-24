import type { Pane } from "../protocol/v1.ts";
import { language } from "./words.ts";

const WORDS = {
  en: { unrestored: "herdr could not restore this terminal", folderGone: (folder: string) => `Its folder is not there: ${folder}. Close this terminal, or bring the folder back and restart herdr, which ends everything that runs in it.` },
  ko: { unrestored: "herdr가 이 터미널을 되살리지 못했어요", folderGone: (folder: string) => `쓰던 폴더가 없어요: ${folder}. 이 터미널을 닫거나, 폴더를 되돌리고 herdr를 다시 시작하세요. 다시 시작하면 herdr에서 돌던 것이 모두 끝나요.` },
}[language];

/** In place of the terminal of a pane that herdr could not bring back. */
export function Unrestored({ pane: { unrestored: why = "", folder } }: { pane: Pane }) {
  return <div role="status" className="m-auto flex max-w-110 flex-col gap-2 p-8 text-center text-dim">
    <p className="text-text">{WORDS.unrestored}</p>
    {/* herdr says it in English; most often a folder is gone, as of a worktree that was deleted, which Linux says behind its name */}
    <p className="wrap-anywhere">{/^Saved directory/.test(why) ? WORDS.folderGone(folder.replace(/ \(deleted\)$/, "")) : why}</p>
  </div>;
}
