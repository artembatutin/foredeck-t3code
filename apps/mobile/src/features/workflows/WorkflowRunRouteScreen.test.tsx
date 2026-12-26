/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import { expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { WorkflowQuestion } from "@t3tools/contracts/workflow";
import { act, type ComponentProps, type ReactNode, useState } from "react";
import { createRoot } from "react-dom/client";
import { vi } from "vite-plus/test";

import { QuestionCard } from "./WorkflowRunRouteScreen";

const { answer } = vi.hoisted(() => ({ answer: vi.fn() }));

vi.mock("react-native", () => {
  const Container = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return { Platform: { OS: "ios" }, Pressable: Container, Text: Container, View: Container };
});
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({}) }));
vi.mock("@react-navigation/native", () => ({ StackActions: {}, useNavigation: () => ({}) }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  AppTextInput: (props: {
    readonly value: string;
    readonly accessibilityLabel: string;
    readonly onChangeText: (text: string) => void;
  }) => (
    <input
      aria-label={props.accessibilityLabel}
      value={props.value}
      onChange={(event) => props.onChangeText(event.target.value)}
    />
  ),
}));
vi.mock("../../components/ui/Button", () => ({
  Button: (props: {
    readonly label: string;
    readonly disabled?: boolean;
    readonly onPress: () => void;
  }) => (
    <button type="button" disabled={props.disabled} onClick={props.onPress}>
      {props.label}
    </button>
  ),
}));
vi.mock("../../components/RelativeTime", () => ({ RelativeTime: () => null }));
vi.mock("../../components/ui/AppBar", () => ({}));
vi.mock("../../components/ui/Dialog", () => ({}));
vi.mock("../../components/ui/EmptyState", () => ({}));
vi.mock("../../components/ui/ScreenScrollView", () => ({}));
vi.mock("../../lib/openExternalUrl", () => ({}));
vi.mock("../../state/server", () => ({ serverEnvironment: {} }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => answer }));
vi.mock("./WorkflowStepCard", () => ({
  Card: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  plain: (text: string) => text,
  reportFailure: () => {},
}));
vi.mock("./WorkflowsScreen", () => ({ WORKFLOW_TONE_CLASS: {}, WorkflowChip: () => null }));
vi.mock("./WorkflowSubject", () => ({}));
vi.mock("./WorkflowTimeline", () => ({}));
vi.mock("../../fd/workflow-run-retry", () => ({}));
vi.mock("../../state/query", () => ({}));
vi.mock("../../state/session", () => ({}));

const question = (
  choiceDetails: Array<{ value: string; requireReason: boolean }> = [],
): WorkflowQuestion => ({
  runId: "run-1",
  name: "ship",
  request: { title: "Ship it?", choices: ["Yes", "No"], choiceDetails },
  askedAt: "2026-12-26T10:00:00.000Z",
  thread: null,
});

function HeldCard(props: { readonly question: WorkflowQuestion; readonly canAnswer: boolean }) {
  const [reason, setReason] = useState<ComponentProps<typeof QuestionCard>["reason"]>(null);
  return (
    <QuestionCard
      environmentId={EnvironmentId.make("env-1")}
      question={props.question}
      canAnswer={props.canAnswer}
      onOpenThread={null}
      reason={reason}
      onReason={setReason}
    />
  );
}

async function renderCard(props: { readonly question: WorkflowQuestion; canAnswer?: boolean }) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  answer.mockReset();
  answer.mockResolvedValue({ _tag: "Success" });
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () =>
    root.render(<HeldCard question={props.question} canAnswer={props.canAnswer ?? true} />),
  );
  const button = (label: string) =>
    [...container.querySelectorAll("button")].find((node) => node.textContent === label);
  const press = (label: string) => act(async () => button(label)!.click());
  const field = () => container.querySelector("input");
  return {
    container,
    button,
    press,
    field,
    [Symbol.asyncDispose]: async () => {
      await act(async () => root.unmount());
      vi.unstubAllGlobals();
    },
  };
}

it("opens the reason field from Add a reason where no choice requires one", async () => {
  await using card = await renderCard({ question: question() });
  expect(card.field()).toBeNull();
  expect(card.button("Add a reason")).toBeDefined();
  await card.press("Add a reason");
  expect(card.field()?.value).toBe("");
  expect(card.container.textContent).not.toContain("needs a reason");
  expect(card.button("Add a reason")).toBeUndefined();
});

it("sends a reason typed after Add a reason with the choice pressed next", async () => {
  await using card = await renderCard({ question: question() });
  await card.press("Add a reason");
  const input = card.field()!;
  await act(async () => {
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setValue.call(input, "Tests pass");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await card.press("No");
  expect(answer).toHaveBeenCalledTimes(1);
  expect(answer).toHaveBeenCalledWith({
    environmentId: "env-1",
    input: { runId: "run-1", name: "ship", choice: "No", reason: "Tests pass" },
  });
});

it("opens the field for a choice that requires a reason and sends nothing", async () => {
  await using card = await renderCard({
    question: question([{ value: "No", requireReason: true }]),
  });
  await card.press("No");
  expect(card.field()?.value).toBe("");
  expect(card.container.textContent).toContain("No needs a reason.");
  expect(answer).not.toHaveBeenCalled();
});

it("names a choice that requires a reason under a field opened by Add a reason", async () => {
  await using card = await renderCard({
    question: question([{ value: "No", requireReason: true }]),
  });
  await card.press("Add a reason");
  expect(card.container.textContent).not.toContain("needs a reason");
  await card.press("No");
  expect(card.container.textContent).toContain("No needs a reason.");
  expect(answer).not.toHaveBeenCalled();
});

it("offers no Add a reason where the connection cannot answer", async () => {
  await using card = await renderCard({ question: question(), canAnswer: false });
  expect(card.button("Add a reason")).toBeUndefined();
});

it("cannot add a reason while an answer is being sent", async () => {
  await using card = await renderCard({ question: question() });
  answer.mockReturnValue(new Promise(() => {}));
  await card.press("Yes");
  expect(card.button("Add a reason")?.disabled).toBe(true);
});
