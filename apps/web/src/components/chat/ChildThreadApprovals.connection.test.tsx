import type { ChildThreadApproval } from "@t3tools/client-runtime/state/thread-requests";
import { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  canRespond: true,
  approvals: [] as ReadonlyArray<ChildThreadApproval>,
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
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => state.approvals }));
vi.mock("../../state/session", () => ({ useEnvironmentScope: () => state.canRespond }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("../../state/threads", () => ({
  childThreadApprovalsAtom: () => null,
  threadEnvironment: { respondToApproval: {} },
}));
vi.mock("./ApprovalText", () => ({ ApprovalText: ({ text }: { text: string }) => text }));
vi.mock("./PushHooksApprovalDetails", () => ({ PushHooksApprovalDetails: () => null }));
vi.mock("./ComposerPendingApprovalActions", () => ({
  ComposerPendingApprovalActions: ({ disabled }: { disabled?: boolean }) => (
    <button disabled={disabled}>Approve</button>
  ),
}));

import { ChildThreadApprovals } from "./ChildThreadApprovals";

const SENTENCE = "This connection cannot respond to approvals.";

const textOf = (node: ReactTestInstance): string =>
  node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");

const entry = (
  responseCapability: ChildThreadApproval["approval"]["responseCapability"],
): ChildThreadApproval => ({
  thread: { environmentId: EnvironmentId.make("child-env"), threadId: ThreadId.make("child") },
  title: "Compile task",
  approval: {
    requestId: RuntimeRequestId.make("approval"),
    requestKind: "command",
    detail: "Run compiler",
    createdAt: "2026-12-21T00:00:00.000Z",
    responseCapability,
  },
});

describe("a child thread approval over a connection without the operate scope", () => {
  let renderer: ReactTestRenderer | undefined;
  afterEach(() => {
    act(() => renderer?.unmount());
    renderer = undefined;
  });

  const render = (canRespond: boolean, approval: ChildThreadApproval) => {
    state.canRespond = canRespond;
    state.approvals = [approval];
    act(() => {
      renderer = create(<ChildThreadApprovals threadRef={null} onOpenThread={() => {}} />);
    });
    return {
      text: textOf(renderer!.root),
      approve: renderer!.root.findAllByType("button").filter((b) => textOf(b) === "Approve"),
    };
  };

  it("says why its greyed choices cannot be used", () => {
    const { text, approve } = render(false, entry("live"));
    expect(text).toContain(SENTENCE);
    expect(approve.map((b) => b.props.disabled)).toEqual([true]);
  });

  it("says nothing about the connection when it can respond", () => {
    const { text, approve } = render(true, entry("live"));
    expect(text).not.toContain(SENTENCE);
    expect(approve.map((b) => b.props.disabled)).toEqual([false]);
  });

  it("leaves the gone-process notice alone", () => {
    const { text } = render(false, entry("not_resumable"));
    expect(text).toContain("Provider process is gone");
    expect(text).not.toContain(SENTENCE);
  });
});
