import { fileTask } from "../../platform/file-pool.ts";
import type { InfoOperation } from "./file-view.ts";
import type { FileTaskHandlers } from "./file-tasks.ts";

async function typeOnly(others: Omit<FileTaskHandlers, "info">): Promise<InfoOperation["result"]> {
  // @ts-expect-error An unknown operation cannot be sent to the pool.
  void fileTask<InfoOperation>({ op: "missing", path: "notes.txt" });
  // @ts-expect-error File info requires a string path, not a number.
  void fileTask<InfoOperation>({ op: "info", path: 5 });
  // @ts-expect-error The worker must implement every operation, including info.
  const missing: FileTaskHandlers = others;
  // @ts-expect-error A walk result cannot be sent back for an info request.
  const wrong: FileTaskHandlers = { ...others, info: () => ["notes.txt"] };
  void missing; void wrong;
  return fileTask<InfoOperation>({ op: "info", path: "notes.txt" });
}
void typeOnly;
