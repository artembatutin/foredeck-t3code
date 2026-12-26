/// <reference lib="dom" />
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { CommandId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect } from "e2e";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import { T3_HOME } from "../e2e.config.ts";
import { rpcClient, runPromise, test, WEB } from "./t3.ts";

const uuid = Effect.flatMap(SecureRandom.SecureRandom, (random) => random.uuidV4());

const linkThreadItems = Effect.fn("scenario.linkThreadItems")(
  function* (origin: string, threadId: ThreadId) {
    const client = yield* rpcClient(T3_HOME, origin);
    for (const [number, title, updatedAt] of [
      [101, "First pull request", "2026-01-01T00:00:00.000Z"],
      [102, "Second pull request", "2026-01-02T00:00:00.000Z"],
    ] as const) {
      const key = {
        threadId,
        host: "github.scenario.invalid",
        repository: "example/demo",
        number,
      };
      yield* client["orchestration.dispatchCommand"]({
        type: "thread.pull-request.link",
        commandId: CommandId.make(yield* uuid),
        ...key,
        url: `https://github.scenario.invalid/example/demo/pull/${number}`,
        source: "manual",
      });
      yield* client["orchestration.dispatchCommand"]({
        type: "thread.pull-request-link.sync",
        commandId: CommandId.make(yield* uuid),
        ...key,
        snapshot: {
          state: "open",
          title,
          headBranch: `change-${number}`,
          baseBranch: "main",
          isDraft: false,
          updatedAt,
          syncedAt: updatedAt,
        },
        stack: null,
      });
    }
  },
  Effect.scoped,
  Effect.provide(NodeCrypto.layer),
);

test(
  "An expanded pull request list in thread details stays expanded when returning to a thread",
  WEB,
  async ({ t3, app, browser, screen }) => {
    const project = await t3.project("demo");
    const stackedThread = await t3.thread({
      project,
      title: "Stacked pull requests",
      messages: ["Stacked prompt"],
    });
    await t3.thread({
      project,
      title: "Other thread",
      messages: ["Other thread prompt"],
    });
    await runPromise(linkThreadItems(app.baseUrl ?? "", ThreadId.make(stackedThread.threadId)));

    await browser.setViewport({ width: 1440, height: 900 });
    await t3.open(stackedThread);

    const detailsCard = browser.locator("[data-thread-details-card]");
    const prList = browser.locator("[data-thread-details-card] [data-thread-details-pr-list]");
    const showMore = detailsCard.getByRole("button", "Show 1 more", { exact: true });

    await detailsCard.getByText("#102: Second pull request", { exact: true }).waitFor();

    // Expand the collapsed list in Thread Details.
    await showMore.tap();
    await prList.waitFor();

    // Leave the thread for one without pull requests, then come back.
    const sidebar = browser.locator('[data-sidebar="sidebar"]');
    await sidebar.getByRole("button", /^Other thread/).tap();
    await screen.getByText("Other thread prompt", { exact: true }).waitFor();
    await sidebar.getByRole("button", /^Stacked pull requests/).tap();
    await detailsCard.getByText("#102: Second pull request", { exact: true }).waitFor();

    await app.screenshot("returned-to-thread");
    const prExpandedAfterReturn = await prList.isVisible();

    // Reload the app and check that persistence survives a full page reload.
    await t3.open(stackedThread);
    await detailsCard.getByText("#102: Second pull request", { exact: true }).waitFor();

    await app.screenshot("after-reload");
    const prExpandedAfterReload = await prList.isVisible();

    expect(
      prExpandedAfterReturn,
      "Expanded pull request list stays expanded after switching threads and returning",
    ).toBe(true);
    expect(
      prExpandedAfterReload,
      "Expanded pull request list stays expanded after reloading the page",
    ).toBe(true);

    // Collapsing again persists too.
    await detailsCard.getByRole("button", "Show less", { exact: true }).tap();
    await prList.waitFor({ state: "detached" });
    await sidebar.getByRole("button", /^Other thread/).tap();
    await screen.getByText("Other thread prompt", { exact: true }).waitFor();
    await sidebar.getByRole("button", /^Stacked pull requests/).tap();
    await detailsCard.getByText("#102: Second pull request", { exact: true }).waitFor();
    expect(
      await prList.isVisible(),
      "Collapsed pull request list stays collapsed after switching threads and returning",
    ).toBe(false);
  },
);
