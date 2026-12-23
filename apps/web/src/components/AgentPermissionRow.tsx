import type { ComponentType, ReactNode } from "react";

import { AGENT_PERMISSIONS, PERMISSION_ON, permissionOptions, savedPermission, withPermission } from "../lib/agentLaunchMode.ts";
import { useT, type Translate } from "../lib/i18n.ts";
import { useMachineId } from "../lib/machineContext.tsx";
import { useSettings } from "../lib/settings.ts";
import { SettingsRow, SettingsSelect, Toggle } from "./SettingsControls.tsx";

interface RowProps {
  /** the agent's name, in a list of agents; without it the row stands among that agent's own details */
  name?: string | undefined;
  mark?: ReactNode;
}

/** the agents whose choice Ovis keeps in a setting of its own, each with what the choice is called and does */
const WORDS: Readonly<Record<string, { label: (t: Translate) => string; help: (t: Translate) => string }>> = {
  claude: { label: (t) => t("Permission mode"), help: (t) => t("The permission mode a new Claude Code starts in when you open it from New workspace, New tab or New worktree. Agent default leaves it to Claude Code's own settings, and a running agent is not changed.") },
  codex: { label: (t) => t("Sandbox and approvals"), help: (t) => t("The sandbox and approval preset a new Codex starts with when you open it from New workspace, New tab or New worktree. Agent default leaves it to Codex's own settings, and a running agent is not changed.") },
};

/** the agents that ask Ovis itself, by a setting of the PC that starts them */
const ASKED_HERE: Readonly<Record<string, ComponentType<RowProps>>> = { pi: PiApprovalsRow };

/** whether an agent has such a row; one that asks Ovis has it on its own PC only */
export const takesPermission = (agent: string, local: boolean): boolean => Object.hasOwn(ASKED_HERE, agent) ? local : Object.hasOwn(WORDS, agent) || Object.hasOwn(AGENT_PERMISSIONS, agent);

/**
 * What an agent started from Ovis may do without asking, as its own launch takes it: Claude Code's mode, Codex's sandbox and
 * approvals, pi's question before a shell command, another agent's flag; nothing for an agent whose launch takes none.
 * Ovis adds launch flags only: the agents' own config files are never written.
 */
export function AgentPermissionRow({ agent, name, mark }: RowProps & { agent: string }) {
  const { settings, update } = useSettings();
  const t = useT();
  const Asked = Object.hasOwn(ASKED_HERE, agent) ? ASKED_HERE[agent] : undefined;
  if (Asked !== undefined) return <Asked name={name} mark={mark} />;
  const options = permissionOptions(agent, t);
  if (options === null) return null;
  const standard = options[0]!.value;
  const value = savedPermission(settings, agent);
  const choose = (choice: string): void => update((latest) => withPermission(latest, agent, choice));
  const reset = { changed: value !== standard, restore: () => choose(standard) };
  const flag = AGENT_PERMISSIONS[agent];
  if (flag?.kind === "switch") {
    const label = withoutAsking(name, t("Run without asking"));
    return (
      <SettingsRow mark={mark} label={label} keywords={`${flag.args.join(" ")} ${t("approve allow ask before running auto yolo dangerous commands")}`} resetAlso={reset}>
        <Toggle label={label} checked={value === PERMISSION_ON} onChange={(on) => choose(on ? PERMISSION_ON : standard)} />
      </SettingsRow>
    );
  }
  const id = name === undefined ? `agent-${agent}-mode` : `settings-${agent}-launch-mode`;
  const words = Object.hasOwn(WORDS, agent) ? WORDS[agent] : undefined;
  return (
    <SettingsRow mark={mark} label={name ?? words?.label(t) ?? t("Permission mode")} keywords={[flag?.flag, ...options.map((option) => option.label), t("approve allow ask before running auto yolo dangerous commands")].join(" ")} htmlFor={id} resetAlso={reset} description={words?.help(t)}>
      <SettingsSelect id={id} value={value} onChange={(event) => choose(event.target.value)}>
        {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </SettingsSelect>
    </SettingsRow>
  );
}

const withoutAsking = (name: string | undefined, words: string): string => name === undefined ? words : `${name} · ${words}`;

/** Whether a pi this PC's server starts asks before each shell command (apps/host/approvals/pi.ts): on, as the other agents' switches, skips asking. */
function PiApprovalsRow({ name, mark }: RowProps) {
  const { settings, update } = useSettings();
  const t = useT();
  if (useMachineId() !== "local") return null;
  const label = withoutAsking(name, t("Run without asking"));
  return (
    <SettingsRow mark={mark} label={label} keywords={t("approve allow ask before running auto yolo dangerous commands")} reset={["piApprovals"]}
      description={t("On: pi runs each shell command without asking, here and in its terminal. Applies from the next start.")}>
      <Toggle label={label} checked={!settings.piApprovals} onChange={(skip) => update({ piApprovals: !skip })} />
    </SettingsRow>
  );
}
