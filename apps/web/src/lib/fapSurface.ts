export interface FapSurfaceLink {
  readonly threadId?: string | undefined;
  readonly machineId?: string | undefined;
  readonly harness?: string | undefined;
  readonly cwd?: string | undefined;
}

const FAP_PARAMS = ["fap", "fap_thread", "fap_machine", "fap_harness", "fap_cwd"] as const;

function nonEmpty(value: string | null): string | undefined {
  if (value === null) return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function readFapLink(search: string): FapSurfaceLink | null {
  if (search.length <= 1 || !search.includes("fap")) return null;
  const query = new URLSearchParams(search);
  const flag = query.get("fap");
  const threadId = nonEmpty(query.get("fap_thread"));
  const enabled = flag === "1" || flag === "true" || threadId !== undefined;
  if (!enabled) return null;

  const machineRaw = nonEmpty(query.get("fap_machine"));
  const machineId = machineRaw === "local" ? undefined : machineRaw;
  const harness = nonEmpty(query.get("fap_harness"));
  const cwd = nonEmpty(query.get("fap_cwd"));

  return {
    ...(threadId !== undefined ? { threadId } : {}),
    ...(machineId !== undefined ? { machineId } : {}),
    ...(harness !== undefined ? { harness } : {}),
    ...(cwd !== undefined ? { cwd } : {}),
  };
}

export function stripFapParams(search: string): string {
  const query = new URLSearchParams(search);
  for (const name of FAP_PARAMS) query.delete(name);
  const text = query.toString();
  return text.length > 0 ? `?${text}` : "";
}

export function writeFapParams(search: string, link: FapSurfaceLink): string {
  const query = new URLSearchParams(search);
  for (const name of FAP_PARAMS) query.delete(name);
  query.set("fap", "1");
  if (link.threadId !== undefined && link.threadId.trim().length > 0) {
    query.set("fap_thread", link.threadId.trim());
  }
  if (link.machineId !== undefined && link.machineId.trim().length > 0 && link.machineId !== "local") {
    query.set("fap_machine", link.machineId.trim());
  }
  if (link.harness !== undefined && link.harness.trim().length > 0) {
    query.set("fap_harness", link.harness.trim());
  }
  if (link.cwd !== undefined && link.cwd.trim().length > 0) {
    query.set("fap_cwd", link.cwd.trim());
  }
  const text = query.toString();
  return text.length > 0 ? `?${text}` : "";
}
