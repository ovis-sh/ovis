import { Component, type ReactNode } from "react";
import { today } from "./way.ts";
import { t } from "./words.ts";

interface Props {
  children: ReactNode;
  /** Once this is another one it is drawn anew. */
  of?: unknown;
  /** What stands there instead of the usual words. `again` draws it anew. */
  instead?: (again: () => void, error: unknown) => ReactNode;
}
interface State { broke: { error: unknown } | null; of: unknown }

/** Holds a mistake in drawing to its place: without this around it React takes the whole page away. The console of the browser has the mistake. */
export class Held extends Component<Props, State> {
  override state: State = { broke: null, of: this.props.of };
  static getDerivedStateFromProps({ of }: Props, state: State): State | null { return of === state.of ? null : { broke: null, of }; }
  static getDerivedStateFromError(error: unknown): Pick<State, "broke"> { return { broke: { error } }; }
  #again = (): void => this.setState({ broke: null });
  override render(): ReactNode {
    const { broke } = this.state, { children, instead = (again, error) => <Broken again={again} error={error} /> } = this.props;
    return broke ? instead(this.#again, broke.error) : children;
  }
}

/** Says that a part could not be drawn. Who writes to us about it can say what the mistake was, also from a phone. */
export const Broken = ({ again, error, children }: { again: () => void; error: unknown; children?: ReactNode }) => <div role="alert" className="m-auto max-w-full p-8 text-center text-sm text-dim">
  {children ?? <p>{t.broken}</p>}
  <p className="mt-1 font-mono text-xs break-words">{String(error)}</p>
  <button type="button" className="mt-2 min-h-11 px-3 font-medium text-accent" onClick={again}>{children ? t.reload : t.tryAgain}</button>
</div>;

/** Nothing of the page is left: it is loaded anew, or the earlier screens are there. */
export const pageBroke = (_: () => void, error: unknown): ReactNode => <main className="flex h-full flex-col bg-panel">
  <Broken again={() => location.reload()} error={error}><h1 className="font-semibold text-strong">{t.pageBroke}</h1></Broken>
  <a className="mx-auto mb-[calc(2rem+env(safe-area-inset-bottom,0px))] flex min-h-11 items-center px-3 text-sm text-accent" href={today()}>{t.openInOld}</a>
</main>;
