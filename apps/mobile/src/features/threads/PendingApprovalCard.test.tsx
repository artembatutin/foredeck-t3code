/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import type { EnvironmentId, RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import type { ProviderRequestKind } from "@t3tools/contracts/providerPolicy";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import type { PendingApproval } from "@t3tools/client-runtime/work-log/thread-feed";

type Children = { children?: ReactNode };

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  View: ({ children }: Children) => <div>{children}</div>,
  ScrollView: ({ children }: Children) => <div>{children}</div>,
  Pressable: ({ children, onPress }: Children & { onPress?: () => void }) => (
    <div onClick={onPress}>{children}</div>
  ),
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: Children) => <span>{children}</span>,
}));
vi.mock("../../components/ui/Button", () => ({
  Button: (props: { label: string }) => <button type="button">{props.label}</button>,
}));
vi.mock("../../state/session", () => ({ useEnvironmentScope: () => true }));

import { PendingApprovalCard } from "./PendingApprovalCard";

function render(approval: Partial<PendingApproval> & Pick<PendingApproval, "requestKind">) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() =>
    root.render(
      <PendingApprovalCard
        environmentId={"environment-1" as EnvironmentId}
        canOperateThread
        approval={{
          requestId: "request-1" as RuntimeRequestId,
          createdAt: "2026-12-21T00:00:00.000Z",
          responseCapability: "live",
          ...approval,
        }}
        respondingApprovalId={null}
        onRespond={async () => {}}
      />,
    ),
  );
  return {
    // The card's second line: under the "Approval needed" label.
    heading: () => container.querySelectorAll("div > span")[1]?.textContent,
    text: () => container.textContent ?? "",
    hasElementReading: (text: string) =>
      [...container.querySelectorAll("*")].some((element) => element.textContent === text),
    [Symbol.dispose]() {
      act(() => root.unmount());
    },
  };
}

const HEADINGS: ReadonlyArray<[ProviderRequestKind, string]> = [
  ["command", "Command approval"],
  ["file-change", "File change approval"],
  ["file-read", "File read approval"],
  ["permission", "App permission approval"],
  ["mcp-elicitation", "App access approval"],
];

it.each(HEADINGS)("heads a %s approval without an app name by what it asks for", (kind, label) => {
  using screen = render({ requestKind: kind });

  expect(screen.heading()).toBe(label);
  expect(screen.hasElementReading(kind)).toBe(false);
  // "command" and "permission" are also English words in the copy; the hyphenated kinds are not.
  if (kind.includes("-")) expect(screen.text()).not.toContain(kind);
});

it("heads an approval with an app name by that name", () => {
  using screen = render({ requestKind: "mcp-elicitation", appName: "Linear" });

  expect(screen.heading()).toBe("Linear");
  expect(screen.text()).not.toContain("App access approval");
  expect(screen.text()).not.toContain("mcp-elicitation");
});
