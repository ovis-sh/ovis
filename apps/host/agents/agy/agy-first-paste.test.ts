import { describe, expect, it } from "bun:test";
import { type Fixture, withOwner } from "../../core/agy-owner-gate.fake.ts";
import { agyBinding, agySelection } from "../../panes/agy-selection.ts";
import { inputLedger, typingOf } from "../../terminal/input-ledger.ts";

const rule = "─".repeat(52);
const banner = `Antigravity CLI 1.6.1\n/project\n${rule}`;
const empty = `${banner}\n>\n${rule}\n? for shortcuts`;
const box = (draft: string) => `${banner}\n> ${draft}\n${rule}`;
const lines = Array.from({ length: 18 }, (_, n) => `Read file ${n}`).join("\n");
const long = "🌱".repeat(1001) + "\n\nReport back.";

async function submit(f: Fixture, text: string, screen: string, initial = empty) {
  f.unwritten(() => f.writes.length ? screen : initial);
  const selection = await agySelection(f.id);
  expect(selection).toContain("unwritten:agy:");
  const target = agyBinding(f.pane, selection, "runtime")!;
  await f.delivery.pendingFrames.submit(f.connect(), {
    type: "submit", id: 1, pane_id: f.id, delivery: "immediate", agent_only: true, expected_target: target,
    text, payload: text.replace(/\n/g, "\r"),
  });
  await f.settle();
}

describe.if(process.platform === "linux")("Agy 1.6 first paste", () => {
  for (const [text, draft] of [[lines, "[Pasted text #1 +18 lines]"], [long, "[Pasted text #1 1015 chars]"]] as const) {
    it(`sends exactly one Enter for ${draft} on herdr`, () => withOwner(async f => {
      await submit(f, text, box(draft));
      expect(f.replies).toMatchObject([{ ok: true }]);
      expect(f.writes).toEqual([`A:pane.send_text:${text}`, "A:pane.send_keys:Enter"]);
      expect(await agySelection(f.id)).toBeNull();
    }));

    it(`sends exactly one Enter for ${draft} on hc`, () => withOwner(async f => {
      await f.withCore(async () => {
        await submit(f, text, box(draft));
        return 0;
      }, () => {});
      expect(f.replies).toMatchObject([{ ok: true }]);
      expect(f.writes).toEqual([`A:hc.input:\x1b[200~${text}\x1b[201~`, "A:hc.input:\r"]);
    }));
  }

  const folded = "[Pasted text #1 +18 lines]";
  it("leaves a fold already in the editor untouched", () => withOwner(async f => {
    await submit(f, lines, box(folded), box(folded) + "\n? for shortcuts");
    expect(f.writes).toEqual([]);
    expect(f.replies).toMatchObject([{ ok: false, code: "input_draft" }]);
  }));

  it("checks the whole paste's code point count, including the task suffix", () => withOwner(async f => {
    await submit(f, long, box("[Pasted text #1 1001 chars]"));
    expect(f.writes).toEqual([`A:pane.send_text:${long}`]);
  }));

  it("rechecks the folded draft after hc attaches to send Enter", () => withOwner(async f => {
    await f.withCore(async () => {
      await submit(f, lines, box(folded));
      return 0;
    }, () => { if (f.writes.length) f.hooks.idleScreen = () => box(folded + " edit"); });
    expect(f.writes).toEqual([`A:hc.input:\x1b[200~${lines}\x1b[201~`]);
    expect(f.replies).toMatchObject([{ ok: false }]);
  }));

  it.each([
    box("[Pasted text #2 +18 lines]"), box("[Pasted text #1 +17 lines]"),
    box("other " + folded), box(folded + "\n  other"), box(folded) + "\nSwitch Model",
    box(folded).replace("/project", "✦ earlier reply"), box(folded).replace(/─+$/u, rule.slice(1)),
    box(folded) + "\nesc to cancel", box(folded) + "\nDo you trust this folder?",
  ])("withholds Enter on a changed first screen (%#)", screen => withOwner(async f => {
    await submit(f, lines, screen);
    expect(f.writes).toEqual([`A:pane.send_text:${lines}`]);
    expect(f.replies).toMatchObject([{ ok: false, code: "pasted_not_sent" }]);
  }));

  for (const change of ["input", "conversation"]) {
    it(`withholds Enter after intervening ${change} even with the expected fold`, () => withOwner(async f => {
      f.hooks.read = () => {
        if (!f.writes.length) return;
        delete f.hooks.read;
        if (change === "input") inputLedger.record(f.id, typingOf("other"));
        else f.move("B");
      };
      await submit(f, lines, box(folded));
      expect(f.writes).toEqual([`A:pane.send_text:${lines}`]);
      expect(f.replies).toMatchObject([{ ok: false }]);
    }));
  }
});
