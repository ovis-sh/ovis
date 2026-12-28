import { describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { SettingsProvider } from "../lib/settings.ts";
import { ComposerStatusRow, type ComposerStatusRowProps } from "./ComposerStatus.tsx";

const paneModel: ComposerStatusRowProps["paneModel"] = {
  agent: "codex", state: null, trouble: null, phase: { kind: "idle" },
  shown: { model: "gpt-6.3-astra", effort: "high" },
  change: async () => {}, settle: () => {}, readAgain: () => {}, opener: { current: null },
};
const usage: ComposerStatusRowProps["usage"] = {
  usage: undefined, usageActiveLimit: undefined, usageDetail: "", usageCaption: "",
  usageRecorded: null, usageAccessible: "", usageTitleHead: "",
};

describe("composer Fast mode", () => {
  const render = (fast: boolean | undefined, live?: boolean) => renderToStaticMarkup(
    <SettingsProvider>
      <ComposerStatusRow statusRef={{ current: null }} hintRef={{ current: null }} active connected shownStatus="idle"
        hint={null} hintText={null} agent="codex" agentLabel="Codex" mobile={false} usage={usage} backgroundTasks={0}
        paneModel={live === undefined ? paneModel : { ...paneModel, state: {
          via: "omo", models: [], efforts: [], current: { model: "gpt-6.3-astra", effort: "high" }, fast_mode: live,
        } }}
        metadata={{ model: "gpt-6.3-astra", reasoning_effort: "high", ...(fast === undefined ? {} : { fast_mode: fast }) }} />
    </SettingsProvider>,
  );

  it("draws an accessible Fast label only when the current status reports it", () => {
    const languages = Object.getOwnPropertyDescriptor(navigator, "languages");
    Object.defineProperty(navigator, "languages", { configurable: true, value: ["en"] });
    try {
      expect(render(true)).toContain('title="Fast mode"');
      expect(render(true)).toContain('class="visually-hidden">Fast mode</span>');
      expect(render(false)).not.toContain('class="composer-fast');
      expect(render(undefined)).not.toContain('class="composer-fast');
      expect(render(false, true)).toContain('title="Fast mode"');
      expect(render(true, false)).not.toContain('class="composer-fast');
    } finally {
      if (languages) Object.defineProperty(navigator, "languages", languages);
      else Reflect.deleteProperty(navigator, "languages");
    }
  });
});
