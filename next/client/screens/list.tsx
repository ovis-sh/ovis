import type { Pane, Pc, Status, Workspace } from "../../protocol/v1.ts";
import type { ScreenProps } from "../main.tsx";

/** What a status is called; one that is at rest needs no word, nor does a plain terminal, whose status nobody tells. */
const WORDS: Partial<Record<Status, string>> = { blocked: "Question", done: "Done", working: "Working", unknown: "Unknown" };

function Row({ pane }: { pane: Pane }) {
  const word = pane.agent && WORDS[pane.status];
  return (
    <li className="row">
      <span className="grow">
        <span className="title">{pane.title}</span>
        <span className="quiet">{pane.agent?.name ?? "Terminal"}</span>
      </span>
      {word && <span className={`chip ${pane.status}`}>{word}</span>}
    </li>
  );
}

/** Why the list may not be what the PC shows now. */
function notice(connection: ScreenProps["pc"]["connection"], pc: Pc | undefined): string | null {
  if (connection === "connecting") return "Connecting…";
  if (connection === "lost") return "No connection to this PC. Trying again.";
  return pc?.problem ? `${pc.runtime} does not answer (${pc.problem}). Trying again.` : null;
}

/** The workspaces and agents of this PC, those that wait for a person first. */
export function List({ pc: { connection, entities } }: ScreenProps) {
  const pc = entities.get("pc") as Pc | undefined;
  const workspaces = (pc?.workspaces ?? []).flatMap((id) => entities.get(`workspace:${id}`) as Workspace | undefined ?? []);
  const panesOf = (workspace: Workspace) => workspace.panes.flatMap((id) => entities.get(`pane:${id}`) as Pane | undefined ?? []);
  const waiting = (["blocked", "done"] as const).flatMap((status) => workspaces.flatMap(panesOf).filter((pane) => pane.status === status));
  const note = notice(connection, pc);
  if (connection === "signed_out") return <main><p>Sign in to this PC first. <a href="/">Open Ovis</a></p></main>;
  return (
    <main>
      <h1>{pc?.name ?? "Ovis"}</h1>
      {note && <p className="note" role="status">{note}</p>}
      {waiting.length > 0 && <section>
        <h2>Waiting for you</h2>
        <ul className="cards">{waiting.map((pane) => <Row key={pane.id} pane={pane} />)}</ul>
      </section>}
      {pc && <section>
        <h2>Workspaces</h2>
        {workspaces.length === 0 && !note && <p className="quiet">Nothing is open on this PC.</p>}
        {workspaces.map((workspace) => <section key={workspace.id}>
          <h3>{workspace.name}</h3>
          <ul>{panesOf(workspace).map((pane) => <Row key={pane.id} pane={pane} />)}</ul>
        </section>)}
      </section>}
    </main>
  );
}
