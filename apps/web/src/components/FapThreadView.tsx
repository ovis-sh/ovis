import { useState, type FormEvent, type KeyboardEvent } from "react";
import { ChevronDown, Square, Terminal } from "lucide-react";

import "./FapThreadView.css";

import {
  useFapThread,
  type FapPlanItem,
  type FapRequestItem,
  type FapUsageSnapshot,
  type HandoffMode,
  type Json,
  type LinkUnavailable,
  type UseFapThreadOptions,
} from "../lib/fap/useFapThread.ts";

export interface FapThreadViewProps extends UseFapThreadOptions {
  readonly className?: string | undefined;
  readonly onSwitchToTerminal?: (() => void) | undefined;
}

function formatCompactCount(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}k`;
  return String(count);
}

function formatUsageLabel(usage: FapUsageSnapshot): { summary: string; cost?: string | undefined } {
  const parts: string[] = [];
  if (usage.contextUsed !== undefined && usage.contextSize !== undefined && usage.contextSize > 0) {
    const pct = Math.round((usage.contextUsed / usage.contextSize) * 100);
    parts.push(`${formatCompactCount(usage.contextUsed)} / ${formatCompactCount(usage.contextSize)} (${pct}%)`);
  } else if (usage.totalTokens !== undefined) {
    parts.push(`${formatCompactCount(usage.totalTokens)} tok`);
  } else if (usage.inputTokens !== undefined || usage.outputTokens !== undefined) {
    const total = (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
    parts.push(`${formatCompactCount(total)} tok`);
  }
  const cost = usage.costUsd !== undefined ? `$${usage.costUsd.toFixed(usage.costUsd < 0.01 ? 4 : 3)}` : undefined;
  return { summary: parts.join(" · "), cost };
}

function describeUnavailable(why: LinkUnavailable | undefined): { title: string; body: string; detail?: string | undefined } {
  if (why === undefined) {
    return {
      title: "Agent link unavailable",
      body: "Structured agent mode is unavailable on this host. Your existing terminal and chat views remain available.",
    };
  }
  const detail = "detail" in why ? why.detail : undefined;
  switch (why.reason) {
    case "not_offered":
      return {
        title: "Structured agent mode not offered on this host",
        body: "This PC's Ovis host does not expose the structured agent bridge yet. Existing terminal and chat views remain available.",
      };
    case "not_installed":
      return {
        title: "Agent bridge not installed on this host",
        body: "Install or enable the agent bridge on this PC to use the structured agent view. Existing terminal and chat views remain available.",
        detail,
      };
    case "runtime_missing":
      return {
        title: "Agent runtime missing on this host",
        body: "The required agent runtime was not found on this PC. Existing terminal and chat views remain available.",
        detail,
      };
    case "app_outdated":
      return {
        title: "App update required",
        body: "This host speaks a newer agent protocol version than this browser client. Reload or update the app, or continue using the terminal view.",
      };
    case "link_version":
    case "link_serve_missing":
      return {
        title: "Host agent bridge update required",
        body: "The agent bridge on this PC speaks an incompatible protocol version. Update it on the host, or continue using the terminal view.",
        detail,
      };
    case "bad_command":
    case "start_failed":
    case "hello_failed":
    case "lost":
    case "closed":
      return {
        title: "Agent link disconnected",
        body: "Could not reach the structured agent link on this host right now. Existing terminal and chat views remain available.",
        detail,
      };
  }
}

function roleLabel(role: string): string {
  switch (role) {
    case "user":
      return "You";
    case "assistant":
      return "Assistant";
    case "thought":
      return "Thought";
    case "system":
      return "System";
    default:
      return role;
  }
}

function PlanPanel({ plan }: { readonly plan: FapPlanItem }) {
  const completed = plan.entries.filter((entry) => entry.status === "completed").length;
  const total = plan.entries.length;
  const label = total > 0 ? `Plan (${completed}/${total})` : "Plan";

  return (
    <details className="fap-plan" open>
      <summary className="fap-plan-summary">{label}</summary>
      {plan.entries.length > 0 ? (
        <ul className="fap-plan-list">
          {plan.entries.map((entry) => (
            <li key={entry.id} className="fap-plan-entry" data-status={entry.status}>
              <span aria-hidden="true">
                {entry.status === "completed" ? "[x]" : entry.status === "in_progress" ? "[~]" : "[ ]"}
              </span>
              <span>{entry.text}</span>
            </li>
          ))}
        </ul>
      ) : (
        plan.markdown !== undefined && <p className="fap-message-body">{plan.markdown}</p>
      )}
    </details>
  );
}

function RequestCard({
  request,
  disabled,
  onAnswer,
}: {
  readonly request: FapRequestItem;
  readonly disabled: boolean;
  readonly onAnswer: (requestId: string, answer: Json) => Promise<void>;
}) {
  const [textAnswer, setTextAnswer] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const submitOption = async (value: Json) => {
    setSubmitting(true);
    try {
      await onAnswer(request.requestId, value);
    } finally {
      setSubmitting(false);
    }
  };

  const submitText = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = textAnswer.trim();
    if (trimmed.length === 0) return;
    setSubmitting(true);
    try {
      await onAnswer(request.requestId, { text: trimmed });
      setTextAnswer("");
    } finally {
      setSubmitting(false);
    }
  };

  const isDisabled = disabled || submitting;
  const isQuestion = request.approvalKind === "question" || request.options.length === 0;

  return (
    <section className="fap-request-card" aria-label={request.title} data-request-id={request.requestId}>
      <div className="fap-request-head">
        <span className="fap-request-kind">{request.approvalKind ?? request.requestKind}</span>
        <span className="fap-request-title">{request.title}</span>
      </div>
      {request.description !== undefined && <p className="fap-request-desc">{request.description}</p>}
      {request.options.length > 0 && (
        <div className="fap-request-options">
          {request.options.map((option) => (
            <button
              key={option.id}
              type="button"
              className="fap-btn"
              disabled={isDisabled}
              onClick={() => void submitOption(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
      )}
      {isQuestion && (
        <form className="fap-request-form" onSubmit={(event) => void submitText(event)}>
          <input
            type="text"
            className="fap-request-input"
            aria-label={`Answer for ${request.title}`}
            placeholder="Type your response..."
            value={textAnswer}
            disabled={isDisabled}
            onChange={(event) => setTextAnswer(event.target.value)}
          />
          <button type="submit" className="fap-btn fap-btn-primary" disabled={isDisabled || textAnswer.trim().length === 0}>
            Submit
          </button>
        </form>
      )}
    </section>
  );
}

/**
 * Coexisting structured Agent Surface component rendering a live V2 thread timeline,
 * instant model/reasoning pickers, usage badge, terminal handoff split button,
 * subagent cancellation, V2 approval/question request cards, and optimistic interrupt controls.
 */
export function FapThreadView({ className, onSwitchToTerminal, ...options }: FapThreadViewProps) {
  const thread = useFapThread(options);
  const { state } = thread;
  const [draft, setDraft] = useState("");
  const [handoffOpen, setHandoffOpen] = useState(false);

  const writesDisabled = thread.connectionStatus !== "connected" || thread.readOnly || thread.writesHeld !== undefined;
  const isWorking = state.turnStatus === "running" || state.interrupting;
  const statusTag =
    thread.connectionStatus === "unavailable"
      ? "unavailable"
      : state.interrupting
        ? "interrupting"
        : state.turnStatus === "running"
          ? "running"
          : thread.connectionStatus;
  const statusLabel =
    thread.connectionStatus === "unavailable"
      ? "Unavailable"
      : state.interrupting
        ? "Interrupting..."
        : state.turnStatus === "running"
          ? "Running"
          : thread.connectionStatus === "connecting"
            ? "Connecting..."
            : "Idle";

  const usageDisplay = state.usage !== undefined ? formatUsageLabel(state.usage) : undefined;
  const messagesById = new Map(state.messages.map((item) => [item.id, item]));
  const toolCallsById = new Map(state.toolCalls.map((item) => [item.id, item]));
  const noticesById = new Map(state.notices.map((item) => [item.id, item]));

  const handleHandoff = async (mode: HandoffMode) => {
    setHandoffOpen(false);
    await thread.openInTerminal(mode);
  };

  const handleSend = async (event?: FormEvent) => {
    event?.preventDefault();
    const trimmed = draft.trim();
    if (trimmed.length === 0 || writesDisabled) return;
    setDraft("");
    await thread.send(trimmed);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void handleSend();
    }
  };

  return (
    <div className={className ? `fap-thread ${className}` : "fap-thread"}>
      <header className="fap-header">
        <div className="fap-header-identity">
          {options.harness !== undefined && <span className="fap-harness-badge">{options.harness}</span>}
          <span className="fap-thread-title">{state.title ?? options.threadId}</span>
          <span className="fap-status-pill" data-status={statusTag}>
            {statusLabel}
          </span>
        </div>

        <div className="fap-header-controls">
          <label className="fap-picker">
            <span>Model</span>
            <select
              className="fap-select"
              aria-label="Model"
              value={state.config.model ?? ""}
              disabled={writesDisabled || state.config.availableModels.length === 0}
              onChange={(event) => void thread.setModel(event.target.value)}
            >
              {state.config.availableModels.length === 0 ? (
                <option value="">Default</option>
              ) : (
                state.config.availableModels.map((modelOption) => (
                  <option key={modelOption} value={modelOption}>
                    {modelOption}
                  </option>
                ))
              )}
            </select>
          </label>

          <label className="fap-picker">
            <span>Reasoning</span>
            <select
              className="fap-select"
              aria-label="Reasoning"
              value={state.config.reasoning ?? ""}
              disabled={writesDisabled || state.config.availableReasoning.length === 0}
              onChange={(event) => void thread.setReasoning(event.target.value)}
            >
              {state.config.reasoning === undefined && <option value="">Default</option>}
              {state.config.availableReasoning.map((level) => (
                <option key={level} value={level}>
                  {level}
                </option>
              ))}
            </select>
          </label>

          {usageDisplay !== undefined && (usageDisplay.summary.length > 0 || usageDisplay.cost !== undefined) && (
            <span className="fap-usage-badge" data-testid="fap-usage-badge">
              {usageDisplay.summary.length > 0 && <span>{usageDisplay.summary}</span>}
              {usageDisplay.cost !== undefined && <span className="fap-usage-cost">{usageDisplay.cost}</span>}
            </span>
          )}

          <div className="fap-handoff-wrap">
            <button
              type="button"
              className="fap-handoff-primary"
              disabled={thread.connectionStatus !== "connected" || thread.handoffPending || thread.readOnly}
              onClick={() => void handleHandoff("auto")}
            >
              <Terminal size={13} aria-hidden="true" />
              <span>{thread.handoffPending ? "Opening..." : "Open in Terminal"}</span>
            </button>
            <button
              type="button"
              className="fap-handoff-toggle"
              aria-label="Terminal handoff options"
              aria-expanded={handoffOpen}
              disabled={thread.connectionStatus !== "connected" || thread.handoffPending || thread.readOnly}
              onClick={() => setHandoffOpen((open) => !open)}
            >
              <ChevronDown size={13} aria-hidden="true" />
            </button>
            {handoffOpen && !thread.readOnly && (
              <div className="fap-handoff-popover" data-handoff-options="true">
                <button
                  type="button"
                  className="fap-handoff-option"
                  onClick={() => void handleHandoff("auto")}
                >
                  <span>Auto (Co-attach / Fork)</span>
                  <span className="fap-handoff-option-note">Keep web writes active when supported</span>
                </button>
                <button
                  type="button"
                  className="fap-handoff-option"
                  onClick={() => void handleHandoff("fork")}
                >
                  <span>Fork Session</span>
                  <span className="fap-handoff-option-note">Open an independent terminal copy</span>
                </button>
                <button
                  type="button"
                  className="fap-handoff-option"
                  onClick={() => void handleHandoff("takeover")}
                >
                  <span>Takeover (--resume)</span>
                  <span className="fap-handoff-option-note">Exclusive terminal control; locks web writes</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {thread.handoffResult !== undefined && (
        <div
          className={thread.handoffResult.warning ? "fap-banner fap-banner-warning" : "fap-banner fap-banner-readonly"}
          role="status"
          data-testid="fap-handoff-banner"
        >
          <span>
            Opened in terminal pane {thread.handoffResult.paneId} ({thread.handoffResult.mode}).
            {thread.handoffResult.warning ? ` ${thread.handoffResult.warning}` : ""}
          </span>
        </div>
      )}

      <main className="fap-timeline">
        {thread.connectionStatus === "unavailable" ? (
          <section className="fap-unavailable" role="status" data-testid="fap-unavailable">
            {(() => {
              const info = describeUnavailable(thread.unavailable);
              return (
                <>
                  <h2 className="fap-unavailable-title">{info.title}</h2>
                  <p className="fap-unavailable-body">{info.body}</p>
                  {info.detail !== undefined && <p className="fap-unavailable-detail">{info.detail}</p>}
                  <div className="fap-unavailable-actions">
                    <button type="button" className="fap-btn" onClick={thread.retry}>
                      Retry
                    </button>
                    {onSwitchToTerminal !== undefined && (
                      <button type="button" className="fap-btn fap-btn-primary" onClick={onSwitchToTerminal}>
                        Open Terminal View
                      </button>
                    )}
                  </div>
                </>
              );
            })()}
          </section>
        ) : (
          <>
            {state.plans.map((plan) => (
              <PlanPanel key={plan.id} plan={plan} />
            ))}

            {state.subagents.length > 0 && (
              <section className="fap-subagents" aria-label="Subagents">
                {state.subagents.map((subagent) => (
                  <div key={subagent.id} className="fap-subagent-row" data-subagent-id={subagent.id}>
                    <div className="fap-subagent-meta">
                      <span className="fap-subagent-title">{subagent.title}</span>
                      {subagent.description !== undefined && (
                        <span className="fap-subagent-desc">{subagent.description}</span>
                      )}
                    </div>
                    <span className="fap-subagent-state" data-state={subagent.state}>
                      {subagent.state}
                    </span>
                    {subagent.cancellable && (
                      <button
                        type="button"
                        className="fap-btn"
                        disabled={writesDisabled}
                        onClick={() => void thread.cancelEntity(subagent.id, "subagent")}
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                ))}
              </section>
            )}

            {state.timeline.length === 0 && state.pendingRequests.length === 0 && (
              <div className="fap-empty">
                {thread.connectionStatus === "connecting" ? "Connecting to agent thread..." : "No events yet."}
              </div>
            )}

            {state.timeline.map((entry) => {
              if (entry.kind === "message") {
                const message = messagesById.get(entry.id);
                if (message === undefined) return null;
                return (
                  <article key={`msg-${message.id}`} className="fap-message" data-role={message.role}>
                    <div className="fap-message-head">
                      <span>{message.name ?? roleLabel(message.role)}</span>
                      {message.streaming && <span className="fap-message-streaming">Streaming...</span>}
                    </div>
                    <p className="fap-message-body">{message.text}</p>
                  </article>
                );
              }

              if (entry.kind === "tool_call") {
                const tool = toolCallsById.get(entry.id);
                if (tool === undefined) return null;
                return (
                  <details key={`tool-${tool.id}`} className="fap-tool-call" data-tool-status={tool.status}>
                    <summary className="fap-tool-head">
                      <span className="fap-tool-name">{tool.name}</span>
                      {tool.title !== undefined && <span className="fap-tool-title">{tool.title}</span>}
                      <span className="fap-tool-status" data-status={tool.status}>
                        {tool.status}
                      </span>
                    </summary>
                    {tool.outputText.length > 0 && <pre className="fap-tool-output">{tool.outputText}</pre>}
                  </details>
                );
              }

              const notice = noticesById.get(entry.id);
              if (notice === undefined) return null;
              return (
                <div key={`notice-${notice.id}`} className="fap-notice" data-severity={notice.severity} role="status">
                  <strong>{notice.title}</strong>
                  {notice.description !== undefined && <span> — {notice.description}</span>}
                </div>
              );
            })}

            {state.pendingRequests.map((request) => (
              <RequestCard
                key={request.requestId}
                request={request}
                disabled={writesDisabled}
                onAnswer={thread.answerRequest}
              />
            ))}
          </>
        )}
      </main>

      <footer className="fap-composer">
        {thread.readOnly && (
          <div className="fap-banner fap-banner-readonly" role="status" data-testid="fap-readonly-banner">
            <span>Read-only session: sending messages and changing settings are disabled.</span>
          </div>
        )}

        {thread.writesHeld !== undefined && (
          <div className="fap-banner fap-banner-held" role="status" data-testid="fap-writes-held-banner">
            <span>
              Handed off to terminal pane{thread.writesHeld.paneId ? ` (${thread.writesHeld.paneId})` : ""}. Web writes are paused.
            </span>
            <button
              type="button"
              className="fap-banner-action"
              disabled={thread.releasePending}
              onClick={() => void thread.releaseHandoff()}
            >
              {thread.releasePending ? "Resuming..." : "Resume here"}
            </button>
          </div>
        )}

        {thread.actionError !== undefined && (
          <div className="fap-banner fap-banner-error" role="alert">
            <span>{thread.actionError}</span>
            <button type="button" className="fap-banner-action" onClick={thread.clearError}>
              Dismiss
            </button>
          </div>
        )}

        <form className="fap-composer-row" onSubmit={(event) => void handleSend(event)}>
          <textarea
            className="fap-composer-input"
            aria-label="Message"
            placeholder={
              thread.writesHeld !== undefined
                ? "Handed off to terminal pane..."
                : thread.readOnly
                  ? "Read-only session"
                  : "Send a message to the agent..."
            }
            value={draft}
            disabled={writesDisabled}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={handleKeyDown}
          />
          {isWorking && (
            <button
              type="button"
              className="fap-btn fap-btn-stop"
              disabled={state.interrupting || writesDisabled}
              onClick={() => void thread.interrupt()}
            >
              <Square size={12} aria-hidden="true" />
              <span>{state.interrupting ? "Interrupting..." : "Stop"}</span>
            </button>
          )}
          <button
            type="submit"
            className="fap-btn fap-btn-primary"
            disabled={writesDisabled || draft.trim().length === 0}
          >
            Send
          </button>
        </form>
      </footer>
    </div>
  );
}
