import { type PointerEvent, useRef, useState } from "react";
import { recall, remember } from "./settings.ts";

/** A size somebody gave a box on this device, in pixels; until then the one of the old client, which kept it under `before`. */
export function useSize(key: string, before: string): [size: number | null, resize: (size: number | null) => void] {
  const [size, setSize] = useState(() => Number(recall(key) ?? recall(before)) || null);
  return [size, (size) => { setSize(size); remember(key, String(size ?? "")); }];
}

/**
 * The edge between two boxes, which stand before and after it. A mouse, a finger or the arrow keys move it and give the
 * first one its size; a double click puts it back. `most` is what that may be of the room both have.
 */
export function Edge({ way, label, size, least, most, resize, onMove, className }: {
  way: "across" | "down"; label: string; size: number | null; least: number; most: (room: number) => number;
  resize: (size: number | null) => void; onMove?: () => void; className: string;
}) {
  const line = useRef<HTMLDivElement>(null), held = useRef<{ from: number; size: number; moved: boolean } | null>(null);
  const sizeOf = (box: Element | null): number => { const { width, height } = box!.getBoundingClientRect(); return way === "across" ? width : height; };
  const at = (event: PointerEvent): number => way === "across" ? event.clientX : event.clientY;
  const first = (): number => sizeOf(line.current!.previousElementSibling);
  const to = (size: number): void => resize(Math.round(Math.max(least, Math.min(most(first() + sizeOf(line.current!.nextElementSibling)), size))));
  const letGo = (): void => { held.current = null; };
  const [less, more] = way === "across" ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
  return (
    <div ref={line} role="separator" tabIndex={0} aria-orientation={way === "across" ? "vertical" : "horizontal"} aria-label={label} aria-valuemin={least} aria-valuenow={size ?? undefined} title={label} className={`touch-none ${className}`}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        held.current = { from: at(event), size: first(), moved: false };
      }}
      onPointerMove={(event) => {
        const start = held.current, by = start ? at(event) - start.from : 0;
        if (!start || (!start.moved && by === 0)) return;
        if (!start.moved) onMove?.();
        start.moved = true;
        to(start.size + by);
      }}
      onPointerUp={letGo} onPointerCancel={letGo} onLostPointerCapture={letGo}
      onDoubleClick={() => resize(null)}
      onKeyDown={(event) => {
        if (event.key !== less && event.key !== more) return;
        event.preventDefault();
        onMove?.();
        to(first() + (event.key === more ? 16 : -16));
      }} />
  );
}
