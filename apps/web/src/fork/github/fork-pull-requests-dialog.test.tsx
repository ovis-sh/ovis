import { expect, spyOn, test } from "bun:test";
import { openPage } from "../../lib/page.fixture.ts";
import { SettingsProvider } from "../../lib/settings.ts";
import { PullRequestsDialog } from "./PullRequestsDialog.tsx";

test("opens the workspace pull request dialog and shows an empty repository", async () => {
  const page = openPage();
  const fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: RequestInfo | URL) => {
    expect(input).toBe("/api/worktree/pull-requests?workspace_id=w1");
    return Response.json({ repository: "owner/repo", pull_requests: [] });
  }, { preconnect: () => {} }));
  try {
    await page.render(<SettingsProvider><PullRequestsDialog workspace={{ workspace_id: "w1", label: "Workspace", active_tab_id: "", number: 1, tab_count: 0, pane_count: 0, focused: false, agent_status: "idle", worktree: null }} onClose={() => {}} onOpened={() => {}} /></SettingsProvider>);
    const dialog = page.window.document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain("Pull requests · owner/repo");
    expect(dialog?.textContent).toContain("No open pull requests.");
  } finally {
    fetch.mockRestore();
    await page.close();
  }
});
