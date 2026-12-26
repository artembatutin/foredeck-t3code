import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";

const mocks = vi.hoisted(() => ({
  available: true,
  start: vi.fn(),
  navigate: vi.fn(),
  toast: vi.fn(),
}));

vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  const sourceGT = await (await import("gt-react/testing")).getGT();
  const passthrough = ({ children }: { children?: unknown }) => children ?? null;
  return { ...gt, useGT: () => sourceGT, useMessages: () => gt.mSource, T: passthrough };
});
vi.mock("../../components/ui/menu", () => ({
  MenuItem: (props: object) => <button data-menu-item {...props} />,
}));
vi.mock("../../components/ui/toast", () => ({ toastManager: { add: mocks.toast } }));
vi.mock("../../state/server", async () => {
  const { Atom } = await import("effect/reactivity");
  return { primaryServerKeybindingsAtom: Atom.make([]) };
});
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => mocks.start }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => mocks.navigate }));
vi.mock("./state", () => ({
  agentReviewCommands: { start: "start" },
  useAgentReviewAvailable: () => mocks.available,
}));

import {
  ReviewWithAgentMenuItem,
  useAgentReviewPaletteActions,
  useAgentReviewStart,
} from "./useAgentReviewStart";

const ENVIRONMENT = EnvironmentId.make("env-1");
const PROJECT = ProjectId.make("project-1");

function PullRequestPage({ canCheckOut }: { readonly canCheckOut: boolean }) {
  const review = useAgentReviewStart({
    environmentId: ENVIRONMENT,
    projectId: PROJECT,
    repository: "group/app",
    number: 12,
    reference: { host: "gitlab.example.com" },
    canCheckOut,
  });
  return <ReviewWithAgentMenuItem review={review} />;
}

function Palette() {
  const actions = useAgentReviewPaletteActions();
  return (
    <>
      {actions.map((action) => (
        <button key={action.value} data-palette onClick={() => void action.run()}>
          {action.title}
        </button>
      ))}
    </>
  );
}

const textOf = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");
const menuItems = (view: ReactTestRenderer) =>
  view.root.findAll((node) => node.type === "button" && node.props["data-menu-item"] === true);
const paletteItems = (view: ReactTestRenderer) =>
  view.root.findAll((node) => node.type === "button" && node.props["data-palette"] === true);

let view: ReactTestRenderer | null = null;
const render = async (canCheckOut: boolean, page = true) => {
  await act(async () => {
    view = create(
      <>
        {page ? <PullRequestPage canCheckOut={canCheckOut} /> : null}
        <Palette />
      </>,
    );
  });
  return view!;
};

beforeEach(() => {
  mocks.available = true;
  mocks.start.mockReset();
  mocks.start.mockResolvedValue({
    _tag: "Success",
    value: { threadId: ThreadId.make("review-1") },
  });
  mocks.navigate.mockReset();
  mocks.toast.mockReset();
});
afterEach(async () => {
  if (view !== null) await act(async () => view!.unmount());
  view = null;
});

const expectStarted = () => {
  expect(mocks.start).toHaveBeenCalledTimes(1);
  expect(mocks.start).toHaveBeenCalledWith({
    environmentId: ENVIRONMENT,
    input: { projectId: PROJECT, repository: "group/app", number: 12, host: "gitlab.example.com" },
  });
  expect(mocks.navigate).toHaveBeenCalledWith({
    to: "/$environmentId/$threadId",
    params: { environmentId: "env-1", threadId: "review-1" },
  });
};

it("starts a review from the Review with agent menu item and opens its thread", async () => {
  const page = await render(true);
  const [item] = menuItems(page);
  expect(textOf(item!)).toContain("Review with agent");
  await act(async () => item!.props.onClick());
  expectStarted();
});

it("starts a review from the palette's Review this pull request while the page shows one", async () => {
  const page = await render(true);
  const [action] = paletteItems(page);
  expect(textOf(action!)).toBe("Review this pull request");
  await act(async () => action!.props.onClick());
  expectStarted();
});

it("offers neither where the user may not check out or the server cannot review", async () => {
  let page = await render(false);
  expect(menuItems(page)).toEqual([]);
  expect(paletteItems(page)).toEqual([]);
  await act(async () => view!.unmount());

  mocks.available = false;
  page = await render(true);
  expect(menuItems(page)).toEqual([]);
  expect(paletteItems(page)).toEqual([]);
});

it("drops the palette command once the page closes", async () => {
  const page = await render(true);
  expect(paletteItems(page)).toHaveLength(1);
  await act(async () => page.update(<Palette />));
  expect(paletteItems(page)).toEqual([]);
});

it("shows a refused start as a toast and stays put", async () => {
  const { AsyncResult } = await import("effect/reactivity");
  const Cause = await import("effect/Cause");
  mocks.start.mockResolvedValue(AsyncResult.failure(Cause.fail(new Error("No checkout"))));
  const page = await render(true);
  await act(async () => menuItems(page)[0]!.props.onClick());
  expect(mocks.navigate).not.toHaveBeenCalled();
  expect(mocks.toast).toHaveBeenCalledWith(
    expect.objectContaining({ type: "error", title: "Could not start the review" }),
  );
});
