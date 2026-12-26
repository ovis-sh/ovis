import { machineOnline } from "../lib/relay/pcSession.ts";
import { useEffect, useRef, useState } from "react";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { SystemReport } from "../../../../packages/protocol/system.ts";
import { useT, type Translate } from "../lib/i18n.ts";
import { pcLoadOn, useSettings } from "../lib/settings.ts";
import { SettingsRow, Toggle } from "./SettingsControls.tsx";
import { useSystemStats } from "../lib/system.ts";
import { formatBytes, formatPercentValue, formatUptime, fullestDisk, SYSTEM_HIGH_PERCENT } from "../lib/systemReport.ts";
import { cn } from "./ui/cn.ts";
import { UiMeterBar, type MeterTone } from "./ui/Meter.tsx";
import { UiPopover, UiPopoverContent, UiPopoverTrigger } from "./ui/Popover.tsx";

const POPOVER_MARGIN = 8;
const POPOVER_GAP = 6;
const SYSTEM_WARN_PERCENT = 70;

const isHigh = (percent: number | null): boolean => percent !== null && Math.round(percent) >= SYSTEM_HIGH_PERCENT;
const isWarn = (percent: number | null): boolean => percent !== null && !isHigh(percent) && Math.round(percent) >= SYSTEM_WARN_PERCENT;
const meterTone = (percent: number | null): MeterTone =>
  percent === null ? "stale" : isHigh(percent) ? "danger" : isWarn(percent) ? "warn" : "ok";

function Meter({ label, percent, caption, meterLabel = label, title, mobile = false }: {
  label: string;
  percent: number | null;
  caption?: string;
  meterLabel?: string;
  title?: string;
  mobile?: boolean;
}) {
  const value = percent === null ? 0 : Math.max(0, Math.min(100, percent));
  const high = isHigh(percent);
  const warn = isWarn(percent);
  const text = formatPercentValue(percent);
  return <div className={cn(
    "stats-meter min-w-0 items-baseline gap-x-2 gap-y-1",
    mobile ? "flex flex-1 flex-wrap justify-between" : "grid grid-cols-[minmax(0,1fr)_auto]",
    high && "is-high", warn && "is-warn",
  )}>
    <span className="stats-meter-label min-w-0 max-w-full truncate font-medium text-text" title={title}>{label}</span>
    <span className="ml-auto inline-flex min-w-0 max-w-full flex-wrap items-baseline justify-end gap-x-2 tabular-nums">
      {caption && <span className="min-w-0 wrap-anywhere text-text-dim">{caption}</span>}
      <span className={cn("stats-meter-value text-right font-semibold", !mobile && "min-w-[4ch]", high ? "text-status-blocked" : warn ? "text-notice" : "text-text-strong")}>{text}</span>
    </span>
    <UiMeterBar
      value={value}
      size="xs"
      tone={meterTone(percent)}
      label={meterLabel}
      valueText={caption ? `${text} (${caption})` : text}
      className="stats-bar col-span-full flex-[1_0_100%]"
    />
  </div>;
}

export function formatCpuCapacity(t: Translate, report: SystemReport): string {
  return report.cpu_percent === null
    ? t("{count} cores", { count: report.cpu_count })
    : t("≈{used} / {total} cores", {
        used: Number((report.cpu_count * report.cpu_percent / 100).toFixed(2)),
        total: report.cpu_count,
      });
}

export function formatCapacity(used: number, total: number): string {
  const usedText = formatBytes(used);
  const totalText = formatBytes(total);
  const [usedValue, usedUnit] = usedText.split(" ");
  const [, totalUnit] = totalText.split(" ");
  return `${usedUnit === totalUnit ? usedValue : usedText} / ${totalText}`;
}

export function GpuReadings({ gpus = [], mobile = false }: { gpus: SystemReport["gpus"]; mobile?: boolean }) {
  const t = useT();
  if (gpus.length === 0) return null;
  return <div className="stats-gpu-readings min-w-0 border-t border-border-hairline pt-2">
    {mobile && <h3 className="m-0 mb-2 font-semibold text-text-strong">{t("GPU")}</h3>}
    <ul className="stats-gpus m-0 flex list-none flex-col gap-2.5 p-0" role="list" aria-label={t("GPU")}>
      {gpus.map((gpu, index) => {
        const name = gpus.some((other, otherIndex) => otherIndex !== index && other.name === gpu.name)
          ? t("{name} ({number})", { name: gpu.name, number: index + 1 })
          : gpu.name;
        return <li key={index} className="flex min-w-0 flex-col gap-1.5">
          {mobile
            ? <span className="wrap-anywhere text-text">{name}</span>
            : <h3 className="m-0 wrap-anywhere text-xs font-semibold text-text-strong">{name}</h3>}
          {gpu.percent !== null && <Meter
            mobile={mobile}
            label={mobile ? t("GPU usage") : t("GPU")}
            meterLabel={t("{metric} for {name}", { metric: t("GPU usage"), name })}
            percent={gpu.percent}
          />}
          {gpu.vram && <Meter
            mobile={mobile}
            label={t("VRAM")}
            meterLabel={t("{metric} for {name}", { metric: t("VRAM"), name })}
            percent={100 * (gpu.vram.used / gpu.vram.total)}
            caption={formatCapacity(gpu.vram.used, gpu.vram.total)}
          />}
        </li>;
      })}
    </ul>
  </div>;
}

export function MachineStats({ report }: { report: SystemReport }) {
  const t = useT();
  return <div className="machine-stats flex flex-col gap-2">
    <Meter label={t("CPU")} percent={report.cpu_percent} caption={formatCpuCapacity(t, report)} />
    {report.memory && <Meter
      label={t("Memory")}
      percent={report.memory.percent}
      caption={formatCapacity(report.memory.used, report.memory.total)}
    />}
    {report.disks.length > 0 && <ul className="stats-disks m-0 flex list-none flex-col gap-2 p-0" aria-label={t("Disks")}>
      {report.disks.map((disk) => <li key={disk.path}>
        <Meter
          label={`${t("Disk")} (${disk.path})`}
          title={disk.path}
          percent={disk.percent}
          caption={formatCapacity(disk.used, disk.total)}
        />
      </li>)}
    </ul>}
    <GpuReadings gpus={report.gpus} />
    <dl className="stats-facts m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 border-t border-border-hairline pt-2 [&_dd]:m-0 [&_dd]:wrap-anywhere [&_dd]:text-right [&_dd]:tabular-nums [&_dd]:text-text [&_dt]:text-text-dim">
      {report.load && <><dt title={t("Load average over 1, 5 and 15 minutes")}>{t("Load")}</dt><dd>{report.load.map((n) => n.toFixed(2)).join(" · ")}</dd></>}
      <dt>{t("Uptime")}</dt><dd>{formatUptime(report.uptime_s, t)}</dd>
    </dl>
  </div>;
}

function spoken(t: Translate, report: SystemReport): string {
  const disk = fullestDisk(report.disks);
  return [
    t("CPU {value}", { value: report.cpu_percent === null ? t("Not measured") : formatPercentValue(report.cpu_percent) }),
    ...(report.memory ? [t("Memory {value}", { value: formatPercentValue(report.memory.percent) })] : []),
    ...(disk ? [t("Disk {value}", { value: formatPercentValue(disk.percent) })] : []),
  ].join(", ");
}

export function formatPcLoad(t: Translate, report: SystemReport): string | null {
  const disk = fullestDisk(report.disks);
  const parts = [
    ...(report.cpu_percent !== null ? [t("CPU {value}", { value: formatPercentValue(report.cpu_percent) })] : []),
    ...(report.memory ? [t("Memory {value}", { value: formatPercentValue(report.memory.percent) })] : []),
    ...(disk ? [t("Disk {value}", { value: formatPercentValue(disk.percent) })] : []),
  ];
  return parts.length > 0 ? parts.join(" · ") : null;
}

/**
 * Asks only while `active` (lib/system.ts), and draws nothing for a herdr-core PC (whose server runs
 * on this PC and cannot read that machine's load: apps/host/services/system-stats.ts) or a PC that cannot say.
 */
export function PcLoadStatus({ machine, active = true }: { machine: Machine | null; active?: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const enabled = active && machine !== null && machineOnline(machine) && machine.kind !== "hc";
  const retryKey = machine ? `${machine.state}:${machine.source_boot_id ?? ""}:${machine.herdr?.version ?? ""}` : "";
  const { report, unavailable } = useSystemStats(machine?.id ?? "local", enabled, retryKey, open);
  const line = enabled && !unavailable && report !== null ? formatPcLoad(t, report) : null;
  const shown = line !== null && machine !== null && report !== null;

  useEffect(() => { if (!shown) setOpen(false); }, [shown]);

  if (!shown) return null;
  const label = t(open ? "Hide system details for {name}" : "Show system details for {name}", { name: machine.name });
  return <div className="pc-load inline-flex min-w-0 flex-[0_1_auto] items-center">
    <UiPopover
      open={open}
      onOpenChange={(nextOpen, details) => {
        if (!nextOpen && details.reason === "escape-key") {
          const key = details.event as KeyboardEvent;
          if (key.isComposing || key.keyCode === 229) {
            details.cancel();
            return;
          }
          details.event.stopPropagation();
          triggerRef.current?.focus();
        }
        setOpen(nextOpen);
      }}
    >
      <UiPopoverTrigger
        ref={triggerRef}
        type="button"
        className="status-bar-item status-bar-load"
        aria-label={`${label}. ${spoken(t, report)}`}
        title={label}
      >
        <span className="status-bar-text">{line}</span>
      </UiPopoverTrigger>
      {/* region, not dialog: a read-only details card holds no focus and must not match PANE_COVER_SELECTOR */}
      <UiPopoverContent
        side="top"
        align="start"
        sideOffset={POPOVER_GAP}
        collisionPadding={POPOVER_MARGIN}
        role="region"
        aria-label={machine.name}
        tabIndex={0}
        initialFocus={false}
        finalFocus={false}
        positionerClassName="z-[var(--z-popover)]"
        className="pc-load-popover flex w-[min(320px,calc(100vw-var(--space-4)))] max-h-[min(var(--available-height),calc(var(--app-height,100dvh)-160px))] flex-col gap-2 overflow-y-auto overscroll-contain p-3 text-xs leading-[var(--lh-tight)] whitespace-normal"
      >
        <header className="pc-load-popover-head flex items-center justify-between gap-2 text-sm font-bold tracking-[var(--tracking-tight)] text-text-strong">
          <span className="pc-load-popover-name truncate">{machine.name}</span>
        </header>
        <MachineStats report={report} />
      </UiPopoverContent>
    </UiPopover>
  </div>;
}

export function PcLoadSetting({ machines }: { machines: readonly Machine[] }) {
  const t = useT();
  const { settings, update } = useSettings();
  return <SettingsRow label={t("Show PC load")} description={t("Show the selected PC's CPU, memory and fullest disk in the status bar or sidebar on this device.")}>
    <Toggle label={t("Show PC load")} checked={pcLoadOn(settings, machines)} onChange={(pcLoad) => update({ pcLoad })} />
  </SettingsRow>;
}
