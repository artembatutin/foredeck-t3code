import type { FactoryRepositoryRow } from "@t3tools/client-runtime/fd/factory";
import { cloneElement, type ReactElement, type ReactNode } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vite-plus/test";

vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  // GT's testing entry renders the English source with no provider.
  const sourceGT = await (await import("gt-react/testing")).getGT();
  return { ...gt, useGT: () => sourceGT };
});
// Base UI's menu reads `window`; the trigger's text is what these tests read.
vi.mock("../../components/ui/menu", () => ({
  Menu: ({ children }: { children?: ReactNode }) => <>{children}</>,
  MenuTrigger: ({ render, children }: { render: ReactElement; children?: ReactNode }) =>
    cloneElement(render, {}, children),
  MenuPopup: () => null,
  MenuItem: () => null,
}));

import { FactoryPullRequestsMenu } from "./FactoryRepositoryList";

let renderer: ReactTestRenderer | undefined;
afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
});

const row = (name: string, number: number | null): FactoryRepositoryRow => ({
  key: name,
  name,
  path: name,
  pullRequest:
    number === null
      ? null
      : { number, url: `https://github.com/acme/${name}/pull/${number}`, threadId: undefined },
  state: number === null ? "not_opened" : "open",
  branch: undefined,
});

const triggerText = (rows: ReadonlyArray<FactoryRepositoryRow>) => {
  act(() => {
    renderer = create(<FactoryPullRequestsMenu rows={rows} />);
  });
  const trigger = renderer!.root.findByType("button");
  return {
    label: trigger.props["aria-label"],
    text: trigger.children.filter((child) => typeof child === "string").join(""),
  };
};

it("counts one pull request among several repositories as 1 PR", () => {
  expect(triggerText([row("app", 12), row("docs", null), row("infra", null)])).toEqual({
    label: "Pull requests of this delivery",
    text: "1 PR",
  });
});

it("counts two pull requests as 2 PRs", () => {
  expect(triggerText([row("app", 12), row("docs", 7), row("infra", null)])).toEqual({
    label: "Pull requests of this delivery",
    text: "2 PRs",
  });
});

// Mobile shows no count: its FactoryRepositoryList lists the pull requests under a "Pull requests"
// heading, one row each, so this plural is web only.
