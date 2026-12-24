import { Kind } from "../kind.tsx";
import { nameFrom } from "./paths.ts";

/**
 * A file or a folder by the sign of its kind and its bare name, in an element of the class `file`; with as much of its folder as
 * tells it from another one beside it, whose ends `shared` has (paths.ts). What stands before that is there for a copy, for the
 * browser's search and for who hears it.
 */
export function FileName({ path, shared = "", folder = /[\\/]$/.test(path) }: { path: string; shared?: string; folder?: boolean }) {
  const from = nameFrom(path, shared);
  return <><Kind of={path} folder={folder} />{from > 0 && <span className="whole">{path.slice(0, from)}</span>}{path.slice(from)}</>;
}
