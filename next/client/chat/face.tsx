import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { addressOf, linkToFile, pictureOf } from "../box/files.ts";
import { isLocalPage } from "../box/pages.ts";
import { Card } from "../card.tsx";
import { type Back, Composer } from "../composer.tsx";
import type { Draft } from "../drafts.ts";
import { useModel } from "../model.tsx";
import { answerTo } from "../news.ts";
import type { Sent } from "../outbox.ts";
import { linkTo, questionIn } from "../pcs.ts";
import type { FaceProps } from "../screens/pane.tsx";
import { use, viewed } from "../used.ts";
import { t } from "./words.ts";
import { look } from "../writing.ts";
import { ChatBox } from "./chat.tsx";
import type { Acts } from "./entries.tsx";
import { BoxAddress, PictureAddress } from "./markdown.tsx";
import { ChatReader } from "./reader.ts";

/** The chat of a pane, with the question that waits and the box a message is written in. */
export function Chat({ pc, pane, outbox, drafts, front, behind, covered }: FaceProps) {
  const { address } = pc, draftKey = `${address}|${pane.id}`;
  const reader = useMemo(() => new ChatReader(address, pane.id), [address, pane.id]);
  const seen = !behind && !covered;
  useEffect(() => seen ? look(address, pane.id, reader.hear) : undefined, [address, pane.id, reader, seen]);
  const all = useSyncExternalStore(outbox.subscribe, outbox.items);
  const sent = useMemo(() => all.filter((item) => item.address === address && item.pane === pane.id), [all, address, pane.id]);
  const stop = useCallback(() => drafts.stops.get(draftKey), [drafts, draftKey]), asks = questionIn(pc, pane.id), model = useModel(address, pane, reader, asks?.id, stop);
  // what its program asks about a change made here its PC answers itself
  const question = asks && model.asks(asks.id) ? undefined : asks;
  // a device that may only watch is given no files
  const box = useCallback((named: string, whole?: boolean): string | null => pc.watch && (whole || !isLocalPage(named)) ? null : (whole ? linkToFile : addressOf)(pc, pane.id, named), [address, pane.id, pc.watch]);
  const picture = useCallback((named: string): string | null => pc.watch ? null : pictureOf(address, pane.id, named), [address, pane.id, pc.watch]);
  const terminal = useMemo(() => <a className="text-accent" href={linkTo(pc, pane.id, "terminal")} data-replace {...use(...viewed("terminal", "pane", pane.agent))}>{t.seeTerminal}</a>, [pc.address, pane.id, pane.agent?.id]);
  const act = useMemo((): Acts => ({
    terminal,
    forget: ({ request }) => outbox.forget(request),
    again: pc.watch ? null : ({ request, what, draft }) => { outbox.forget(request); void outbox.send(address, pane.id, what.kind === "message" ? { ...what, ...reader.view() && reader.end(), over: draft ?? what.over } : what); },
    edit: ({ request, what }) => { outbox.forget(request); if (what.kind === "message") drafts.add(draftKey, { text: what.text, files: what.files.map(({ file }) => file) }); },
  }), [terminal, outbox, drafts, reader, address, pane.id, draftKey, pc.watch]);
  const send = (what: Sent["what"]): Promise<void> => outbox.send(address, pane.id, what);
  // into the box, with their files where they were sent from here, before what was begun since; and out of the chat, whose record does not have them
  const returned = (messages: Back): void => {
    const all = messages.map(({ request, text }): Draft => {
      const what = outbox.items().find((item) => item.request === request)?.what;
      outbox.forget(request);
      return what?.kind === "message" ? { text: what.text, files: what.files.map(({ file }) => file) } : { text, files: [] };
    });
    all.push(drafts.of(draftKey));
    drafts.put(draftKey, { text: all.map(({ text }) => text).filter(Boolean).join("\n"), files: all.flatMap(({ files }) => files) });
  };
  const answered = question && answerTo(sent, address, question);
  const answer = (options: string[], text: string | null): void => { if (question) void send({ kind: "answer", question, options, text }); };
  return (
    <BoxAddress.Provider value={box}><PictureAddress.Provider value={picture}>
      <ChatBox reader={reader} pane={pane} connected={pc.connection === "live"} known={pc.connection === "live" || pc.brief} sent={sent} carded={question?.id} act={act} drafts={pc.watch || !pane.agent ? null : drafts} draftKey={draftKey} />
      {question && <Card key={question.id} question={question} behind={behind} sent={answered} answer={answer} watch={pc.watch} terminal={terminal} />}
      {pc.watch && <p className="flex-none px-safe-4 pt-1 pb-[calc(1rem+env(safe-area-inset-bottom,0px))] text-center text-sm text-dim">{t.onlyWatches}</p>}
      {/* a dialog that only the terminal can answer leaves nothing to write */}
      {!pc.watch && pane.agent && (!question || question.write || question.options.length > 0) && <Composer address={address} pane={pane} front={front} drafts={drafts} draftKey={draftKey} model={model} asked={question && { question, answered, answer }} conversation={() => reader.end().conversation}
        returned={returned}
        send={(text, files) => send({ kind: "message", text, files: files.map((file) => ({ name: file.name, file })), ...reader.end(), stop: stop() })} />}
    </PictureAddress.Provider></BoxAddress.Provider>
  );
}
