import { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ReactNode } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { PendingApproval } from "../../session-logic";

const mocks = vi.hoisted(() => ({
  passthrough: ({ children }: { children?: unknown }) => children ?? null,
}));
vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  // GT's testing entry renders the English source with no provider and no React.
  const sourceGT = await (await import("gt-react/testing")).getGT();
  const passthrough = ({ children }: { children?: unknown }) => children ?? null;
  return {
    ...gt,
    useGT: () => sourceGT,
    useMessages: () => gt.mSource,
    T: passthrough,
    Var: passthrough,
  };
});
vi.mock("../../state/entities", () => ({ useQuietThreadShell: () => undefined }));
vi.mock("../ui/button", () => ({ InlineButton: (props: object) => <button {...props} /> }));
vi.mock("../ui/popover", () => ({
  Popover: mocks.passthrough,
  PopoverPopup: mocks.passthrough,
  PopoverTrigger: mocks.passthrough,
}));
vi.mock("./ApprovalText", () => ({ ApprovalText: ({ text }: { text: string }) => text }));
vi.mock("./PushHooksApprovalDetails", () => ({ PushHooksApprovalDetails: () => null }));
vi.mock("./TimelineToolActivityIcon", () => ({ ToolActivityIconView: () => null }));
vi.mock("./WorkLog", () => ({
  WorkLogRow: ({ label, children }: { label: ReactNode; children: ReactNode }) => (
    <div>
      {label}
      {children}
    </div>
  ),
}));
vi.mock("./ComposerPendingApprovalActions", () => ({
  ComposerPendingApprovalActions: ({ disabled }: { disabled?: boolean }) => (
    <button disabled={disabled}>Approve</button>
  ),
}));

import { TimelinePendingApprovalRow } from "./TimelinePendingApprovalRow";
import { TimelineRowCtx, type TimelineRowSharedState } from "./timelineRowContext";

const SENTENCE = "This connection cannot respond to approvals.";

const textOf = (node: ReactTestInstance): string =>
  node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");

const approval = (responseCapability: PendingApproval["responseCapability"]): PendingApproval => ({
  requestId: RuntimeRequestId.make("approval-1"),
  requestKind: "command",
  detail: "rm -rf build",
  createdAt: "2026-12-21T00:00:00.000Z",
  responseCapability,
});

describe("a timeline approval over a connection that cannot respond", () => {
  let renderer: ReactTestRenderer | undefined;
  afterEach(() => {
    act(() => renderer?.unmount());
    renderer = undefined;
  });

  const render = (canOperateThread: boolean, pending: PendingApproval) => {
    const ctx = {
      respondingRequestIds: [],
      canOperateThread,
      onRespondToApproval: vi.fn(async () => undefined),
      threadRef: { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("t") },
    } as unknown as TimelineRowSharedState;
    act(() => {
      renderer = create(
        <TimelineRowCtx value={ctx}>
          <TimelinePendingApprovalRow approval={pending} />
        </TimelineRowCtx>,
      );
    });
    return { text: textOf(renderer!.root), button: renderer!.root.findAllByType("button") };
  };

  it("says why its greyed choices cannot be used", () => {
    const { text, button } = render(false, approval("live"));
    expect(text).toContain(SENTENCE);
    expect(button.map((b) => b.props.disabled)).toEqual([true]);
  });

  it("says nothing about the connection when it can respond", () => {
    const { text, button } = render(true, approval("live"));
    expect(text).not.toContain(SENTENCE);
    expect(button.map((b) => b.props.disabled)).toEqual([false]);
  });

  it("leaves the gone-process notice alone", () => {
    const { text } = render(false, approval("not_resumable"));
    expect(text).toContain("Provider process is gone");
    expect(text).not.toContain(SENTENCE);
  });
});
