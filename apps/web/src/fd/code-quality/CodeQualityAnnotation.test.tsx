import type { CodeQualityIssue } from "@t3tools/contracts/fd/code-quality";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  triage: vi.fn(),
  describe: vi.fn(),
}));

vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  const sourceGT = await (await import("gt-react/testing")).getGT();
  const passthrough = ({ children }: { children?: unknown }) => children ?? null;
  return {
    ...gt,
    useGT: () => sourceGT,
    useMessages: () => gt.mFallback,
    T: passthrough,
    Var: passthrough,
  };
});
vi.mock("../../components/ui/badge", () => ({
  Badge: ({ children }: { children?: unknown }) => <span>{children as never}</span>,
}));
vi.mock("../../components/ui/button", () => ({
  Button: ({ render: _render, ...props }: { render?: unknown }) => <button {...props} />,
}));
vi.mock("../../components/ui/input", () => ({
  Input: ({ size: _size, ...props }: { size?: unknown }) => <input {...props} />,
}));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => true }));
vi.mock("@t3tools/client-runtime/state/runtime", () => ({
  squashAtomCommandFailure: () => new Error("SonarQube is down"),
}));
vi.mock("./state", () => ({
  codeQualityCommands: {
    triage: { permissionAtom: () => null },
    describeIssue: {},
  },
}));
vi.mock("../../state/use-atom-command", async () => {
  const { codeQualityCommands } = await import("./state");
  return {
    useAtomCommand: (command: unknown) =>
      command === codeQualityCommands.triage ? mocks.triage : mocks.describe,
  };
});

import { CodeQualityAnnotation } from "./CodeQualityAnnotation";

const PROPOSED = "The value is read by the template.";
const issue = (proposal = true): CodeQualityIssue => ({
  key: "AX-1",
  ruleKey: "typescript:S1854",
  ruleName: "Unused assignments should be removed",
  message: "Remove this useless assignment.",
  severity: "MAJOR",
  impacts: [],
  status: "open",
  line: 12,
  endLine: 12,
  url: "https://sonar.acme.test/project/issues?open=AX-1",
  locations: [],
  ...(proposal
    ? { proposal: { proposedBy: "Ada", reason: PROPOSED, proposedAt: "2026-12-18T10:00:00Z" } }
    : {}),
});

const textOf = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");
const button = (view: ReactTestRenderer, text: string) => {
  const found = view.root
    .findAll((node) => node.type === "button")
    .find((node) => textOf(node) === text);
  if (found === undefined) throw new Error(`No button "${text}"`);
  return found;
};
const reasonField = (view: ReactTestRenderer) =>
  view.root.find((node) => node.type === "input" && node.props["aria-label"] === "Reason");
const submit = (view: ReactTestRenderer) =>
  view.root.find((node) => node.type === "button" && node.props.type === "submit");
const click = (view: ReactTestRenderer, text: string) =>
  act(async () => button(view, text).props.onClick());
const type = (view: ReactTestRenderer, value: string) =>
  act(async () => reasonField(view).props.onChange({ target: { value } }));
const errorLine = (view: ReactTestRenderer) =>
  view.root.findAll(
    (node) => node.type === "p" && node.props.className?.includes("text-destructive-foreground"),
  );

let view: ReactTestRenderer | null = null;
const render = async (withProposal = true) => {
  await act(async () => {
    view = create(
      <CodeQualityAnnotation
        group={{ line: 12, issues: [issue(withProposal)], coverage: [] } as never}
        target={{ environmentId: "env-1", projectId: "project-1", number: 7 } as never}
        canTriage
        onChanged={() => {}}
      />,
    );
  });
  return view!;
};

beforeEach(() => {
  mocks.triage.mockReset();
  mocks.describe.mockReset();
});
afterEach(async () => {
  if (view !== null) await act(async () => view!.unmount());
  view = null;
});

it("opens False positive filled with the proposal's reason, and empty without one", async () => {
  const card = await render();
  await click(card, "False positive");
  expect(reasonField(card).props.value).toBe(PROPOSED);
  expect(submit(card).props.disabled).toBe(false);
  await act(async () => view!.unmount());

  view = null;
  const bare = await render(false);
  await click(bare, "False positive");
  expect(reasonField(bare).props.value).toBe("");
});

it("opens Accept empty after False positive was cancelled", async () => {
  const card = await render();
  await click(card, "False positive");
  await click(card, "Cancel");
  expect(card.root.findAll((node) => node.props["aria-label"] === "Reason")).toHaveLength(0);

  await click(card, "Accept");
  expect(reasonField(card).props.value).toBe("");
  expect(submit(card).props.disabled).toBe(true);
});

it("forgets a reason typed under Accept when it is cancelled", async () => {
  const card = await render();
  await click(card, "Accept");
  await type(card, "Legacy code, out of scope");
  await click(card, "Cancel");
  await click(card, "Accept");
  expect(reasonField(card).props.value).toBe("");
});

it("shows a failed triage's error until Cancel", async () => {
  mocks.triage.mockResolvedValue({ _tag: "Failure", cause: null });
  const card = await render();
  await click(card, "Accept");
  await type(card, "Legacy code, out of scope");
  await act(async () =>
    card.root.find((node) => node.type === "form").props.onSubmit({ preventDefault() {} }),
  );
  expect(mocks.triage).toHaveBeenCalledWith(
    expect.objectContaining({
      input: expect.objectContaining({ action: "accept", reason: "Legacy code, out of scope" }),
    }),
  );
  expect(errorLine(card).map(textOf)).toEqual(["SonarQube is down"]);
  expect(reasonField(card).props.value).toBe("Legacy code, out of scope");

  await click(card, "Cancel");
  expect(errorLine(card)).toHaveLength(0);
});
