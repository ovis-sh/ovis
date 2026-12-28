import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import { PcSourceMenu } from "./PcSourceMenu.tsx";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import { useT } from "../lib/i18n.ts";
import { usePhoneSheetBack } from "../lib/sheetHistory.ts";
import { useSystemStats, type SystemState } from "../lib/system.ts";
import { formatBytes, formatPercentValue, fullestDisk } from "../lib/systemReport.ts";

function formatCapacity(used: number, total: number): string {
  const usedText = formatBytes(used);
  const totalText = formatBytes(total);
  const [usedValue, usedUnit] = usedText.split(" ");
  const [, totalUnit] = totalText.split(" ");
  return `${usedUnit === totalUnit ? usedValue : usedText} / ${totalText}`;
}

type LoadPc = { machine: Machine; name: string; online: boolean };
type Selection = { kind: "session" } | { kind: "override"; id: string } | null;

function useLoadMetrics(report: SystemState["report"]) {
  const t = useT();
  const cpuPercent = report?.cpu_percent ?? null;
  const cpuCapacity = report && (cpuPercent === null
    ? t("{count} cores", { count: report.cpu_count })
    : t("≈{used} / {total} cores", {
        used: Number((report.cpu_count * cpuPercent / 100).toFixed(2)),
        total: report.cpu_count,
      }));
  const memory = report?.memory;
  const disk = report ? fullestDisk(report.disks) : null;
  return [
    { kind: "cpu", label: t("CPU"), percent: cpuPercent, capacity: cpuCapacity },
    { kind: "memory", label: t("Memory"), percent: memory?.percent ?? null, capacity: memory && formatCapacity(memory.used, memory.total) },
    { kind: "disk", label: t("Disk"), title: t("Fullest disk"), percent: disk?.percent ?? null, capacity: disk && formatCapacity(disk.used, disk.total), path: disk?.path },
  ];
}

function LoadReadings({ stats, metrics }: { stats: SystemState; metrics: ReturnType<typeof useLoadMetrics> }) {
  const t = useT();
  if (stats.unavailable || stats.report === null || metrics.every(({ percent }) => percent === null)) {
    return <p className="mobile-load-status" role="status">{t(stats.report === null && !stats.unavailable ? "Loading…" : "Unavailable")}</p>;
  }
  return <dl>
    {metrics.map(({ kind, label, title, percent, capacity, path }) => <div key={kind} data-metric={kind}>
      <dt><span title={title}>{label}</span>{capacity && <> <span className="mobile-load-capacity" title={path}>{capacity}</span></>}</dt>
      <dd>
        {percent === null ? <><span aria-hidden="true">—</span><span className="visually-hidden">{t("Not measured")}</span></> : formatPercentValue(percent)}
        <span className="mobile-load-track" aria-hidden="true" style={{ "--load-fill": `${percent ?? 0}%` } as CSSProperties} />
      </dd>
    </div>)}
  </dl>;
}

function InspectedPcReadings({ machine }: { machine: Machine }) {
  const stats = useSystemStats(machine.id, true, machine.herdr?.version ?? "");
  const metrics = useLoadMetrics(stats.report);
  return <LoadReadings stats={stats} metrics={metrics} />;
}

export function MobilePcLoad({ machine, name, options, active }: { machine: Machine; name: string; options: readonly LoadPc[]; active: boolean }) {
  const t = useT();
  const id = useId();
  const menuId = useId();
  const button = useRef<HTMLButtonElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const [selection, setSelection] = useState<Selection>(null);
  const inspected = selection?.kind === "override"
    ? options.find((option) => option.online && option.machine.id === selection.id)
    : undefined;
  const override = inspected?.machine;
  const stats = useSystemStats(machine.id, active && override === undefined, machine.herdr?.version ?? "");
  const glance = useLoadMetrics(stats.report);
  const canOpen = glance.some(({ percent }) => percent !== null)
    || ((stats.unavailable || stats.report !== null) && options.some((pc) => pc.online && pc.machine.id !== machine.id));
  const hasPicker = options.length > 1;

  if (selection !== null) {
    if (!active || (!canOpen && !hasPicker)) setSelection(null);
    else if (selection.kind === "override" && override === undefined) setSelection({ kind: "session" });
  }

  const open = active && selection !== null && (canOpen || hasPicker);
  const shown = active && (canOpen || open);

  const close = () => {
    button.current?.focus({ preventScroll: true });
    setSelection(null);
  };
  usePhoneSheetBack(close, open);
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent): void => {
      if (event.target instanceof Node && (root.current?.contains(event.target) || document.getElementById(menuId)?.contains(event.target))) return;
      setSelection(null);
    };
    document.addEventListener("pointerdown", dismiss, true);
    return () => document.removeEventListener("pointerdown", dismiss, true);
  }, [open, menuId]);

  if (!shown) return null;

  const viewedName = inspected?.name ?? name;
  const label = t(open ? "Hide system details for {name}" : "Show system details for {name}", { name: viewedName });
  return <div ref={root} className="mobile-load" data-own-escape={open ? "" : undefined}
    onBlur={(event) => {
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget) && !document.getElementById(menuId)?.contains(event.relatedTarget)) setSelection(null);
    }}
    onKeyDown={(event) => {
      if (!open || event.defaultPrevented || event.key !== "Escape" || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
      if (event.target instanceof Node && !event.currentTarget.contains(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    }}>
    <button ref={button} type="button" className="mobile-load-trigger" aria-label={label} aria-expanded={open} aria-controls={open ? id : undefined}
      onClick={() => { if (!open) button.current?.focus({ preventScroll: true }); setSelection(open ? null : { kind: "session" }); }}>
      <span className="mobile-load-glance" aria-hidden="true">
        {glance.map(({ kind, percent }) => <span className="mobile-load-track" key={kind} data-metric={kind}
          data-unmeasured={percent === null ? "" : undefined} style={percent === null ? undefined : { "--load-fill": `${percent}%` } as CSSProperties} />)}
      </span>
    </button>
    {open && <section id={id} className="mobile-load-details" aria-labelledby={`${id}-name`} tabIndex={-1}>
      {hasPicker
        ? <div className="mobile-load-picker">
          <h2 id={`${id}-name`}>{t("System")}</h2>
          <PcSourceMenu
            menuId={menuId}
            label={t("PCs")}
            value={(override ?? machine).id}
            className="mobile-load-source"
            sources={options.map(({ machine: pc, name: pcName, online }) => ({
              id: pc.id,
              kind: pc.kind === "local" ? "local" : "remote",
              label: online ? pcName : `${pcName} · ${t("Offline")}`,
              disabled: !online,
            }))}
            onValueChange={(next) => setSelection(next === machine.id ? { kind: "session" } : { kind: "override", id: next })}
          />
        </div>
        : <h2 id={`${id}-name`} title={name}>{name}</h2>}
      {override
        ? <InspectedPcReadings key={JSON.stringify([override.id, override.source_boot_id])} machine={override} />
        : <LoadReadings stats={stats} metrics={glance} />}
    </section>}
  </div>;
}
