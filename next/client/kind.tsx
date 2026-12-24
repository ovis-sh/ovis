import type { ReactNode } from "react";
import { later } from "./later.ts";

const useKinds = later(() => import("./kinds.ts"));

/** The small sign of the kind a file is of, by its name. It comes a moment after the words, and has its room before. `other`: what stands there for a kind that it does not know, in place of a plain sheet. */
export function Kind({ of, folder = false, other }: { of: string; folder?: boolean; other?: ReactNode }) {
  const kinds = useKinds(), known = folder ? kinds?.FOLDER : kinds?.signOf(of);
  if (kinds && !known && other !== undefined) return other;
  const sign = known ?? kinds?.PLAIN;
  return <i className="kind" aria-hidden {...sign && { style: sign.tint, dangerouslySetInnerHTML: { __html: sign.svg } }} />;
}
