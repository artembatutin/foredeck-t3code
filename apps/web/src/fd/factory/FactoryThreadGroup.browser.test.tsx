import type { FactoryGroupedThreadLabel } from "@t3tools/client-runtime/fd/factory";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { SidebarSearchResultRow } from "../../components/sidebar/SidebarThreadRow";
import { makeThreadFixture } from "../../test-fixtures";

const labels = vi.hoisted(() => new Map<string, FactoryGroupedThreadLabel>());

// The groups atom reads each environment's Factory deliveries; this test holds the labels still.
vi.mock(import("./threadGroups"), async (original) => ({
  ...(await original()),
  useFactoryGroupedThreadLabel: (ref: ScopedThreadRef) => labels.get(ref.threadId) ?? null,
}));

const REVIEWER = ThreadId.make("factory-thread:d1:2");
const LABEL = "Code review 1: approved · 1111111";
labels.set(REVIEWER, {
  kind: "review",
  reviewer: null,
  number: 1,
  commit: "1111111",
  ending: "approved",
  blockingFindings: null,
});

const result = (threadId: ThreadId, title: string, resultIndex: number) => (
  <SidebarSearchResultRow
    isSettled={false}
    thread={makeThreadFixture({ id: threadId, title })}
    project={null}
    projectDisplayName={null}
    environmentLabel={null}
    environmentMachine="server"
    providerEntryByInstanceId={new Map()}
    isHighlighted={false}
    isRouteActive={false}
    resultId={`result-${resultIndex}`}
    resultIndex={resultIndex}
    scrollIntoView={false}
    searchMatch={null}
    searchQuery="export"
    onHighlight={() => {}}
    onSelect={() => {}}
    onContextMenu={() => {}}
    onFileDropThreads={() => {}}
  />
);

describe("a grouped thread in the sidebar's search results", () => {
  it("says who reviewed what under its title and to a screen reader; another result does not", async () => {
    await using screen = await render(
      <ul role="listbox">
        {result(REVIEWER, "Review the export", 0)}
        {result(ThreadId.make("thread-own"), "Plan the export", 1)}
      </ul>,
    );
    const reviewer = screen.getByRole("option", { name: /Review the export/ });
    await expect.element(reviewer).toMatchTextContent(LABEL);
    await expect.element(reviewer).toHaveAccessibleDescription(LABEL);
    const own = screen.getByRole("option", { name: /Plan the export/ });
    await expect.element(own).toBeVisible();
    expect(own.element().textContent).not.toContain("Code review");
  });
});
