import type { AnyRouter } from "@tanstack/react-router";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { startMainAppLocationTracking } from "../../components/sidebar/mainAppLocation";
import { SidebarChromeFooter } from "../../components/sidebar/SidebarChrome";
import { SidebarProvider } from "../../components/ui/sidebar";
import { usePullRequestsSupported } from "../../state/environments";
import { rememberWorkSearch } from "../kept-place";
import { useWorkSupported } from "./state";

vi.mock("../../state/environments", { spy: true });
vi.mock("./state", { spy: true });

const THREAD_PATH = "/environment-one/thread-one";

function openFooter() {
  vi.mocked(usePullRequestsSupported).mockReturnValue(true);
  vi.mocked(useWorkSupported).mockReturnValue(true);
  return render(
    <SidebarProvider>
      <SidebarChromeFooter isElectron={false} />
    </SidebarProvider>,
    { router: THREAD_PATH },
  );
}

const buttons = (container: HTMLElement) => [
  ...container.querySelectorAll<HTMLElement>("[data-sidebar=menu-button]"),
];
const bar = (container: HTMLElement) =>
  buttons(container).map((button) => ({
    name: button.getAttribute("aria-label"),
    left: button.getBoundingClientRect().left,
  }));
const open = (container: HTMLElement) =>
  buttons(container)
    .filter((button) => button.dataset.active === "true")
    .map((button) => button.getAttribute("aria-label"));
const at = (router: AnyRouter, pathname: string) =>
  vi.waitFor(() => expect(router.state.resolvedLocation?.pathname).toBe(pathname));

describe("Work in the sidebar's page switcher", () => {
  it("keeps every entry in place on every page and marks the open one", async () => {
    await using screen = await openFooter();
    const router = screen.router!;
    using _tracking = { [Symbol.dispose]: startMainAppLocationTracking(router) };
    const onThread = bar(screen.container);
    expect(onThread.map(({ name }) => name)).toEqual([
      "Threads",
      "Pull requests",
      "Work",
      "Usage",
      "Settings",
    ]);
    expect(open(screen.container)).toEqual(["Threads"]);

    for (const [name, pathname] of [
      ["Work", "/work"],
      ["Pull requests", "/pull-requests"],
      ["Threads", THREAD_PATH],
    ] as const) {
      await screen.getByRole("button", { name, exact: true }).click();
      await at(router, pathname);
      await vi.waitFor(() => expect(open(screen.container)).toEqual([name]));
      expect(bar(screen.container)).toEqual(onThread);
    }
  });

  it("returns to Work as it was left", async () => {
    await using screen = await openFooter();
    using _left = { [Symbol.dispose]: () => rememberWorkSearch({}) };
    const work = { project: "env:a", q: "login", item: "s:1" };
    rememberWorkSearch(work);
    await screen.getByRole("button", { name: "Work", exact: true }).click();
    await at(screen.router!, "/work");
    expect(screen.router!.state.location.search).toEqual(work);
  });
});
