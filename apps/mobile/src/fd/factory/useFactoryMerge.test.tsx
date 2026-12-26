/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import { factoryDeliveryRepositories } from "@t3tools/client-runtime/fd/factory";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { FactoryDeliveryId, type FactoryDeliveryRepository } from "@t3tools/contracts/fd/factory";
import { WorkItemId, WorkSourceId } from "@t3tools/contracts/fd/work-management";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

type AlertButton = { readonly text: string; readonly onPress?: () => void };
const alert = vi.hoisted(() =>
  vi.fn((_title: string, _message: string, _buttons: ReadonlyArray<AlertButton>) => undefined),
);
const permitted = vi.hoisted(() => ({ merge: true, close: true, factory: true }));
const calls = vi.hoisted((): Array<string> => []);
const runAction = vi.hoisted(() => vi.fn());
const closeItemOnMerge = vi.hoisted(() => vi.fn());
const factoryMerge = vi.hoisted(() => vi.fn());

vi.mock("react-native", () => ({ Alert: { alert } }));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: unknown) =>
    atom === "merge-permission"
      ? permitted.merge
      : atom === "close-permission"
        ? permitted.close
        : atom === "factory-merge-permission"
          ? permitted.factory
          : AsyncResult.initial(),
}));
vi.mock("../../components/ui/Button", () => ({
  Button: (props: { label: string; disabled?: boolean; onPress: () => void }) => (
    <button aria-label={props.label} disabled={props.disabled} onClick={props.onPress} />
  ),
}));
vi.mock("../../components/ui/ErrorBanner", () => ({
  ErrorBanner: ({ message }: { message: string }) => <p role="alert">{message}</p>,
}));
vi.mock("../../features/pull-requests/pullRequestGlyphs", () => ({
  PullRequestGlyph: { merged: "merged" },
}));
vi.mock("../../state/entities", () => ({ useEnvironmentServerConfig: () => null }));
vi.mock("../../state/preferences", () => ({ mobilePreferencesAtom: "preferences" }));
vi.mock("../../state/pull-requests", () => ({
  composerPullRequests: {
    runAction: { name: "runAction", permissionAtom: () => "merge-permission" },
    detail: () => "detail",
  },
}));
vi.mock("./state", () => ({
  factoryEnvironment: {
    closeItemOnMerge: { name: "closeItemOnMerge", permissionAtom: () => "close-permission" },
    merge: { name: "factoryMerge", permissionAtom: () => "factory-merge-permission" },
    settings: () => "settings",
  },
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: { name: string }) =>
    command.name === "runAction"
      ? runAction
      : command.name === "factoryMerge"
        ? factoryMerge
        : closeItemOnMerge,
}));
vi.mock("../work-management", () => ({
  useWorkReadable: () => true,
  workEnvironment: { sources: () => "sources" },
}));
const sourceId = WorkSourceId.make("6f9b1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4");
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (atom: unknown) => ({
    data:
      atom === "detail"
        ? {
            number: 42,
            headSha: "abc123",
            state: "open",
            isDraft: false,
            mergeability: "mergeable",
            autoMergeEnabled: false,
            capabilities: { actions: ["merge"], mergeMethods: ["squash"] },
            viewerPermissions: { actions: ["merge"] },
            mergeCapabilities: { squash: true },
          }
        : atom === "sources"
          ? { sources: [{ sourceId, capabilities: { statuses: ["todo", "done"] } }] }
          : atom === "settings"
            ? { repositoryMergeOrder: ["shared", "api"] }
            : null,
  }),
}));

import { FactoryMergeButton, useFactoryMerge } from "./useFactoryMerge";

const environmentId = EnvironmentId.make("env-a");
const projectId = ProjectId.make("project-a");
const deliveryId = FactoryDeliveryId.make("delivery-1");

const repository = (
  path: string,
  number: number,
  outcome?: "merged",
): FactoryDeliveryRepository => ({
  path,
  name: path,
  submodule: false,
  baseBranch: "main",
  changed: true,
  pullRequest: {
    number,
    url: `https://github.com/acme/${path}/pull/${number}`,
    ...(outcome === undefined ? {} : { outcome }),
  },
});
// Three repositories: the project merges shared, then api, then the rest by path.
const threeRepositories = [repository("web", 3), repository("api", 2), repository("shared", 1)];

function Harness({
  repositories,
}: {
  readonly repositories?: ReadonlyArray<FactoryDeliveryRepository>;
}) {
  const merge = useFactoryMerge({
    environmentId,
    projectId,
    reference: { projectId, host: "github.com", repository: "acme/app", number: 42 },
    delivery: {
      deliveryId,
      itemRef: { sourceId, itemId: WorkItemId.make("fd-aaaaaa") },
      itemKey: "fd-aaaaaa",
      invalid: false,
      // As the section and the list row hand them over: rows, by path until the order loads.
      ...(repositories === undefined
        ? {}
        : {
            repositories: factoryDeliveryRepositories({
              repositories,
              pullRequest: undefined,
              branchCleanup: undefined,
            }),
          }),
    },
  });
  return <FactoryMergeButton merge={merge} disabled={false} />;
}

let root: Root;
let container: HTMLElement;

const render = (repositories?: ReadonlyArray<FactoryDeliveryRepository>) =>
  act(() => root.render(<Harness repositories={repositories} />));
const mergeButton = () => container.querySelector<HTMLButtonElement>('button[aria-label="Merge"]');
const confirm = async () => {
  await act(async () => mergeButton()?.click());
  const buttons = alert.mock.calls.at(-1)?.[2] ?? [];
  await act(async () => buttons.find(({ text }) => text === "Merge")?.onPress?.());
};

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  permitted.merge = true;
  permitted.close = true;
  permitted.factory = true;
  calls.length = 0;
  factoryMerge.mockReset();
  alert.mockClear();
  runAction.mockReset();
  closeItemOnMerge.mockReset();
  closeItemOnMerge.mockImplementation(async () => {
    calls.push("closeItemOnMerge");
    return AsyncResult.success({});
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("Merge in the item's Factory section", () => {
  it("merges a ready delivery's pull request once, with the item marked done on merge", async () => {
    runAction.mockImplementation(async () => {
      calls.push("merge");
      return AsyncResult.success({});
    });
    render();
    expect(mergeButton()).not.toBeNull();
    await act(async () => mergeButton()?.click());
    const [title, message] = alert.mock.calls[0] ?? [];
    expect(title).toBe("Merge pull request #42?");
    expect(message).toBe("Merges #42 using squash and marks fd-aaaaaa done when the merge lands.");
    expect(runAction).not.toHaveBeenCalled();

    const buttons = alert.mock.calls[0]?.[2] ?? [];
    await act(async () => buttons.find(({ text }) => text === "Merge")?.onPress?.());
    // Factory is asked first, as on web: once the merge lands the delivery is done and refuses it.
    expect(calls).toEqual(["closeItemOnMerge", "merge"]);
    expect(closeItemOnMerge).toHaveBeenCalledWith({ environmentId, input: { deliveryId } });
    expect(runAction.mock.calls).toEqual([
      [
        {
          environmentId,
          input: {
            projectId,
            repository: "acme/app",
            number: 42,
            host: "github.com",
            action: "merge",
            mergeMethod: "squash",
            expectedHeadSha: "abc123",
          },
        },
      ],
    ]);
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it("shows a failed merge's sentence and leaves Merge usable", async () => {
    runAction.mockImplementation(async () =>
      AsyncResult.failure(Cause.fail(new Error("Required checks have not passed."))),
    );
    render();
    await confirm();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "Required checks have not passed.",
    );
    expect(mergeButton()?.disabled).toBe(false);

    runAction.mockImplementation(async () => AsyncResult.success({}));
    await confirm();
    expect(runAction).toHaveBeenCalledTimes(2);
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it("is not offered without the merge grant", () => {
    permitted.merge = false;
    render();
    expect(container.querySelector("button")).toBeNull();
  });

  it("merges without asking Factory to mark the item done when this device may not ask", async () => {
    permitted.close = false;
    runAction.mockImplementation(async () => AsyncResult.success({}));
    render();
    await confirm();
    expect(alert.mock.calls[0]?.[1]).toBe("This merges #42 using squash.");
    expect(closeItemOnMerge).not.toHaveBeenCalled();
    expect(runAction).toHaveBeenCalledTimes(1);
  });

  it("has Factory merge every pull request of a delivery across several repositories", async () => {
    factoryMerge.mockImplementation(async () => {
      calls.push("factoryMerge");
      return AsyncResult.success({});
    });
    render(threeRepositories);
    await act(async () => mergeButton()?.click());
    const [title, message] = alert.mock.calls[0] ?? [];
    expect(title).toBe("Merge every pull request of this delivery?");
    // Named in the order Factory merges them: the project's merge order, then the rest by path.
    expect(message).toBe(
      "Factory merges shared, api and web in that order, none unless all can, and marks fd-aaaaaa done when they land.",
    );
    const buttons = alert.mock.calls[0]?.[2] ?? [];
    await act(async () => buttons.find(({ text }) => text === "Merge")?.onPress?.());
    // Never the host's merge of the one pull request shown, which could leave the rest open.
    expect(runAction).not.toHaveBeenCalled();
    expect(calls).toEqual(["closeItemOnMerge", "factoryMerge"]);
    expect(factoryMerge).toHaveBeenCalledWith({ environmentId, input: { deliveryId } });

    // Factory's refusal reads under Merge.
    factoryMerge.mockImplementation(async () =>
      AsyncResult.failure(Cause.fail(new Error("No pull request was merged."))),
    );
    await confirm();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "No pull request was merged.",
    );
  });

  it("offers no merge of several repositories without the Factory merge grant", () => {
    permitted.factory = false;
    render(threeRepositories);
    expect(container.querySelector("button")).toBeNull();
  });

  it("names only those left to merge once a merge stopped part way", async () => {
    factoryMerge.mockImplementation(async () => AsyncResult.success({}));
    permitted.close = false;
    render([repository("web", 3), repository("api", 2), repository("shared", 1, "merged")]);
    await confirm();
    expect(alert.mock.calls[0]?.[1]).toBe(
      "Factory merges api and web in that order, and none unless all can.",
    );
    expect(factoryMerge).toHaveBeenCalledWith({ environmentId, input: { deliveryId } });
  });
});
