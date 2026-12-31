import { expect, it } from "bun:test";
import type { PiAskSubmitReply } from "../../../../packages/protocol/pi-ask-bridge.ts";
import { withPiAsk } from "./pi-ask.fake.ts";
import { piAskForm } from "./pi-ask-form.ts";

const NOTHING = { options: [], text: null };

it("says what became of the last answer, as pi-ask tells it, and brings none to a form that was opened anew meanwhile", async () => {
  await withPiAsk(async (pane) => {
    const { bridge } = pane, flow = bridge.state.flows[0]!, form = async () => (await piAskForm(pane.id))!;
    /** The last question of the form, opened at another time than any before it. */
    const last = async () => {
      bridge.state = { ...bridge.state, flows: [{ ...flow, createdAt: bridge.state.flows[0]!.createdAt + 1 }] };
      bridge.submits = [];
      for (let at = 1; at < flow.questions.length; at++) expect(await (await form()).answer(NOTHING)).toBe("delivered");
      return form();
    };
    const became = async (reply: PiAskSubmitReply): Promise<unknown> => { bridge.reply = reply; return [await (await last()).answer(NOTHING), bridge.submits.length]; };
    expect(await became({ ok: true })).toEqual(["delivered", 1]);
    expect(await became({ ok: false, error: "flow_not_found", message: "Ask flow is not active." })).toEqual(["gone", 1]);
    expect(await became({ ok: false, error: "invalid_answer", message: "Unknown option value" })).toEqual(["refused", 1]);
    expect(await became({ ok: false, error: "timeout", message: "pi-ask said nothing" })).toEqual(["unclear", 1]);

    const before = await last();
    bridge.state = { ...bridge.state, flows: [{ ...bridge.state.flows[0]!, createdAt: before.since + 1 }] };
    expect([await before.answer(NOTHING), bridge.submits.length]).toEqual(["gone", 0]);
    expect((await form()).mark).not.toBe(before.mark);
  });
});
