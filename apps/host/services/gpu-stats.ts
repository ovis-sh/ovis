import { execFile } from "node:child_process";
import { access, readdir, readFile, realpath } from "node:fs/promises";
import { basename, join } from "node:path";
import { MAX_SYSTEM_GPU_NAME, MAX_SYSTEM_GPUS, type SystemGpu } from "../../../packages/protocol/system.ts";

const COMMAND_TIMEOUT_MS = 1000;
const DEVICE_TIMEOUT_MS = 1200;
const MAX_DRM_CARDS = MAX_SYSTEM_GPUS * 2;
const MIB = 1024 ** 2;

function run(file: string, args: string[], timeout = COMMAND_TIMEOUT_MS): Promise<string> {
  return new Promise((resolve) => {
    execFile(file, args, {
      encoding: "utf8",
      windowsHide: true,
      timeout,
      killSignal: "SIGKILL",
      maxBuffer: 512 * 1024,
    }, (error, stdout) => {
      // A timeout can cut off the last card midway through a number.
      const interrupted = error && typeof error.code !== "number";
      resolve(interrupted && file !== "intel_gpu_top" ? stdout.slice(0, stdout.lastIndexOf("\n") + 1) : stdout);
    });
  });
}

function integer(raw: string | undefined): number | null {
  if (raw === undefined || !/^\d+$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : null;
}

function utilization(raw: string | undefined): number | null {
  const value = integer(raw);
  return value !== null && value <= 100 ? value : null;
}

function memory(used: number | null, total: number | null, unit = 1): SystemGpu["vram"] {
  if (used === null || total === null || total <= 0 || used > total || !Number.isSafeInteger(total * unit)) return null;
  return { used: used * unit, total: total * unit };
}

export function parseNvidiaSmi(text: string): SystemGpu[] {
  const gpus: SystemGpu[] = [];
  for (const line of text.split(/\r?\n/)) {
    const row = /^(.+),([^,]*),([^,]*),([^,]*)$/.exec(line.trim());
    if (!row) continue;
    const name = row[1]!.trim().replace(/^"(.*)"$/, "$1").slice(0, MAX_SYSTEM_GPU_NAME);
    if (!name) continue;
    const percent = utilization(row[2]!.trim());
    const vram = memory(integer(row[3]!.trim()), integer(row[4]!.trim()), MIB);
    if (percent === null && vram === null) continue;
    gpus.push({ name, percent, vram });
    if (gpus.length === MAX_SYSTEM_GPUS) break;
  }
  return gpus;
}

async function readText(path: string): Promise<string | undefined> {
  return readFile(path, "utf8").then((text) => text.trim(), () => undefined);
}

async function readAmdVram(card: string, device: string): Promise<SystemGpu["vram"]> {
  const type = await readText(join(card, "dev_type"));
  if (type !== undefined && type !== "discrete") return null;
  if (type === undefined) {
    // Older amdgpu kernels expose pcie_bw only on supported discrete GPUs.
    // Check the attribute without sampling it. The VRAM counters alone include APU carveouts.
    const hasPcieCounter = await access(join(device, "pcie_bw")).then(() => true, () => false);
    if (!hasPcieCounter) return null;
  }
  const [used, total] = await Promise.all([
    readText(join(device, "mem_info_vram_used")),
    readText(join(device, "mem_info_vram_total")),
  ]);
  return memory(integer(used), integer(total));
}

export function parseIntelGpuTop(text: string): number | null {
  let sample: unknown;
  try {
    // Older intel_gpu_top streams samples until stopped, leaving the JSON array open.
    const stream = text.trimEnd();
    const parsed: unknown = JSON.parse(stream.endsWith("}") ? stream + "]" : stream);
    if (!Array.isArray(parsed) || parsed.length < 2) return null;
    sample = parsed.at(-1);
  } catch { return null; }
  if (!sample || typeof sample !== "object" || !("engines" in sample)) return null;
  const { engines } = sample;
  if (!engines || typeof engines !== "object") return null;
  let busiest: number | null = null;
  for (const engine of Object.values(engines)) {
    const busy: unknown = engine?.busy;
    if (typeof busy !== "number" || !Number.isFinite(busy) || busy < 0 || busy > 100) continue;
    busiest = busiest === null ? busy : Math.max(busiest, busy);
  }
  return busiest;
}

type DrmSample = { device: string; gpu: SystemGpu };
const pendingCards = new Set<string>();

async function sampleDrmCard(card: string, command: typeof run): Promise<DrmSample | null> {
  const name = basename(card);
  const device = await realpath(join(card, "device")).catch(() => undefined);
  if (!device) return null;
  const driver = await realpath(join(device, "driver")).catch(() => undefined);
  if (!driver) return null;
  if (basename(driver) === "i915") {
    const text = await command("intel_gpu_top", ["-d", `drm:/dev/dri/${name}`, "-J", "-s", "200", "-o", "-"], 600);
    const percent = parseIntelGpuTop(text);
    return percent === null ? null : { device, gpu: { name: `Intel GPU (${name})`, percent, vram: null } };
  }
  if (basename(driver) !== "amdgpu") return null;
  const [busy, vram] = await Promise.all([
    readText(join(device, "gpu_busy_percent")),
    readAmdVram(card, device),
  ]);
  const percent = utilization(busy);
  return percent === null && vram === null ? null : { device, gpu: { name: `AMD Radeon (${name})`, percent, vram } };
}

function sampleCardWithinDeadline(card: string, command: typeof run): Promise<DrmSample | null> {
  if (pendingCards.has(card)) return Promise.resolve(null);
  pendingCards.add(card);
  const work = sampleDrmCard(card, command).catch(() => null).finally(() => { pendingCards.delete(card); });
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), DEVICE_TIMEOUT_MS);
    void work.then((sample) => {
      clearTimeout(timer);
      resolve(sample);
    });
  });
}

export async function readLinuxGpus(drm = "/sys/class/drm", command = run): Promise<SystemGpu[]> {
  const cards = await readdir(drm).catch(() => []);
  const candidates = cards.filter((name) => /^card\d+$/.test(name)).sort().slice(0, MAX_DRM_CARDS);
  const samples = await Promise.all(candidates.map((name) => sampleCardWithinDeadline(join(drm, name), command)));
  const devices = new Set<string>();
  const gpus: SystemGpu[] = [];
  for (const sample of samples) {
    if (sample === null || devices.has(sample.device)) continue;
    devices.add(sample.device);
    gpus.push(sample.gpu);
    if (gpus.length === MAX_SYSTEM_GPUS) break;
  }
  return gpus;
}

export function parseIoAccelerators(text: string): SystemGpu[] {
  const gpus: SystemGpu[] = [];
  for (const service of text.split(/^\s*\+-o /m).slice(1)) {
    const stats = /^\s*\|?\s*"PerformanceStatistics"\s*=\s*\{(.*)\}\s*$/m.exec(service)?.[1];
    if (!stats) continue;
    const raw = /"(?:Device Utilization %|GPU Activity\(%\))"\s*=\s*(\d+)(?=\s*(?:,|$))/.exec(stats)?.[1];
    const percent = utilization(raw);
    if (percent === null) continue;
    const name = /^(.*?)\s+<class /.exec(service)?.[1]?.trim();
    if (!name) continue;
    gpus.push({ name: name.slice(0, MAX_SYSTEM_GPU_NAME), percent, vram: null });
    if (gpus.length === MAX_SYSTEM_GPUS) break;
  }
  return gpus;
}

export async function readGpus(): Promise<SystemGpu[]> {
  if (process.platform === "darwin") {
    return parseIoAccelerators(await run("/usr/sbin/ioreg", ["-r", "-d", "1", "-w", "0", "-c", "IOAccelerator"]));
  }
  if (process.platform !== "linux" && process.platform !== "win32") return [];
  const [nvidia, drm] = await Promise.all([
    run(process.platform === "win32" ? "nvidia-smi.exe" : "nvidia-smi", [
      "--query-gpu=name,utilization.gpu,memory.used,memory.total",
      "--format=csv,noheader,nounits",
    ]),
    process.platform === "linux" ? readLinuxGpus() : [],
  ]);
  return [...parseNvidiaSmi(nvidia), ...drm].slice(0, MAX_SYSTEM_GPUS);
}
