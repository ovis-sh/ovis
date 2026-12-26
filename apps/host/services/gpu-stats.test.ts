import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseIntelGpuTop, parseIoAccelerators, parseNvidiaSmi, readLinuxGpus } from "./gpu-stats.ts";

test("NVIDIA preserves identical product names and independently available metrics", () => {
  const csv = [
    "Unable to determine the device handle for GPU0000:03:00.0",
    '"NVIDIA Model, Special Edition", 0, 0, 4096',
    '"NVIDIA Model, Special Edition", [N/A], 2048, 4096',
    "NVIDIA Other, 72, [Insufficient Permissions], 8192",
    "Unavailable, 101, 80, 40",
    "Unprobed, [N/A], [N/A], [N/A]",
  ].join("\r\n");
  expect(parseNvidiaSmi(csv)).toEqual([
    { name: "NVIDIA Model, Special Edition", percent: 0, vram: { used: 0, total: 4096 * 1024 ** 2 } },
    { name: "NVIDIA Model, Special Edition", percent: null, vram: { used: 2048 * 1024 ** 2, total: 4096 * 1024 ** 2 } },
    { name: "NVIDIA Other", percent: 72, vram: null },
  ]);
});

test("AMD reports VRAM only for discrete cards, and Linux enumerates each device once", async () => {
  const root = await mkdtemp(join(tmpdir(), "ovis-gpu-stats-"));
  const drm = join(root, "drm");
  const linkType = process.platform === "win32" ? "junction" : "dir";
  async function card(name: string, driver: string, files: Record<string, string>, type?: string): Promise<string> {
    const path = join(drm, name);
    const device = join(root, `device-${name}`);
    await Promise.all([mkdir(path, { recursive: true }), mkdir(device), mkdir(join(root, driver), { recursive: true })]);
    await Promise.all([
      symlink(device, join(path, "device"), linkType),
      symlink(join(root, driver), join(device, "driver"), linkType),
      ...Object.entries(files).map(([file, value]) => writeFile(join(device, file), value)),
    ]);
    if (type) await writeFile(join(path, "dev_type"), type);
    return device;
  }
  const counters = { gpu_busy_percent: "0", mem_info_vram_used: "512", mem_info_vram_total: "1024" };
  try {
    const discrete = await card("card0", "amdgpu", { ...counters, pcie_bw: "not read" });
    await card("card1", "amdgpu", { ...counters, gpu_busy_percent: "42" });
    await card("card2", "nvidia", counters);
    await card("card3", "amdgpu", { ...counters, pcie_bw: "", gpu_busy_percent: "55" }, "integrated");
    await card("card4", "amdgpu", { ...counters, gpu_busy_percent: "[N/A]" }, "discrete");
    await card("card5", "amdgpu", { gpu_busy_percent: "83", mem_info_vram_used: "broken" }, "discrete");
    await card("card6", "i915", counters);
    await card("card7", "i915", {});
    await card("card8", "xe", counters);
    for (const alias of ["card9", "card0-HDMI-A-1"]) {
      await mkdir(join(drm, alias));
      await symlink(discrete, join(drm, alias, "device"), linkType);
    }
    const results = await readLinuxGpus(drm, async (file, args) => {
      expect(file).toBe("intel_gpu_top");
      expect(args.slice(2)).toEqual(["-J", "-s", "200", "-o", "-"]);
      if (args[1] === "drm:/dev/dri/card7") throw new Error("permission denied");
      return '[{}, {"engines":{"Render/3D":{"busy":0}}}]';
    });
    expect(results).toEqual([
      { name: "AMD Radeon (card0)", percent: 0, vram: { used: 512, total: 1024 } },
      { name: "AMD Radeon (card1)", percent: 42, vram: null },
      { name: "AMD Radeon (card3)", percent: 55, vram: null },
      { name: "AMD Radeon (card4)", percent: null, vram: { used: 512, total: 1024 } },
      { name: "AMD Radeon (card5)", percent: 83, vram: null },
      { name: "Intel GPU (card6)", percent: 0, vram: null },
    ]);
    expect(await readLinuxGpus(join(root, "missing"))).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Intel uses the busiest valid engine in the last complete sample", () => {
  expect(parseIntelGpuTop('[{},{"engines":{"Video":{"busy":5.2}}}\n')).toBe(5.2);
  expect(parseIntelGpuTop(JSON.stringify([
    { engines: { Video: { busy: 99 } } },
    { engines: { Render: { busy: 23.47 }, Video: { busy: 60.14 }, Copy: { busy: 101 }, Enhance: { busy: "-" } } },
  ]))).toBe(60.14);
  expect(parseIntelGpuTop('[{"engines":{"Video":{"busy":99}}}]')).toBeNull();
  expect(parseIntelGpuTop('[{},{"engines":{"Video":{"busy":99}}},')).toBeNull();
});

test("macOS reads each accelerator's device utilization without inferring VRAM", () => {
  const tree = `
+-o AGXAcceleratorG13X  <class AGXAcceleratorG13X, id 0x1, registered>
  | {
  |   "PerformanceStatistics" = {"Device Utilization %"=0,"In use system memory"=2048}
  | }
+-o AMDRadeonAccelerator  <class AMDRadeonAccelerator, id 0x2, registered>
  {
    "PerformanceStatistics" = {"GPU Activity(%)"=34,"vramUsedBytes"=4096}
  }
+-o OtherAccelerator  <class OtherAccelerator, id 0x3, registered>
  {
    "PerformanceStatistics" = {"Tiler Utilization %"=70}
    "Device Utilization %"=99
  }
`;
  expect(parseIoAccelerators(tree)).toEqual([
    { name: "AGXAcceleratorG13X", percent: 0, vram: null },
    { name: "AMDRadeonAccelerator", percent: 34, vram: null },
  ]);
});
