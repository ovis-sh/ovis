export interface Recording {
  name: string; scene: string; runtime: "herdr1" | "core"; form: "desktop" | "phone";
  size: { cols: number; rows: number }; end: { cols: number; rows: number };
  /** the first event after the runtime's own first paint */
  live: number; bytes: number;
  /** what the runtime itself says the screen shows at the end */
  screen: string;
  events: [ms: number, kind: "o" | "r", data: string | [number, number]][];
}

export async function loadRecording(name: string): Promise<Recording> {
  const response = await fetch(`recordings/${name}.json.gz`);
  if (!response.ok || !response.body) throw new Error(`no recording ${name}`);
  return await new Response(response.body.pipeThrough(new DecompressionStream("gzip"))).json() as Recording;
}
