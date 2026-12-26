/// <reference lib="dom" />
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { CommandId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect } from "e2e";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import { T3_HOME } from "../e2e.config.ts";
import { rpcClient, runPromise, test, WEB } from "./t3.ts";

const uuid = Effect.flatMap(SecureRandom.SecureRandom, (random) => random.uuidV4());

const linkItems = Effect.fn("scenario.linkItems")(
  function* (origin: string, threadId: ThreadId) {
    const client = yield* rpcClient(T3_HOME, origin);
    for (let number = 61; number <= 108; number++) {
      const key = { threadId, host: "github.com", repository: "example/demo", number };
      yield* client["orchestration.dispatchCommand"]({
        type: "thread.pull-request.link",
        commandId: CommandId.make(yield* uuid),
        ...key,
        url: `https://github.com/example/demo/pull/${number}`,
        source: "manual",
      });
      yield* client["orchestration.dispatchCommand"]({
        type: "thread.pull-request-link.sync",
        commandId: CommandId.make(yield* uuid),
        ...key,
        snapshot: {
          state: "open",
          title: `Pull request ${number}`,
          headBranch: `change-${number}`,
          baseBranch: "main",
          isDraft: false,
          updatedAt: null,
          syncedAt: "2026-01-01T00:00:00.000Z",
        },
        stack: null,
      });
    }
  },
  Effect.scoped,
  Effect.provide(NodeCrypto.layer),
);

test(
  "Unlinking a pull request keeps the Linked items list where it was",
  WEB,
  async ({ t3, app, browser, screen }) => {
    const project = await t3.project("demo");
    const thread = await t3.thread({ project, title: "Linked work", messages: ["first"] });
    await runPromise(linkItems(app.baseUrl ?? "", ThreadId.make(thread.threadId)));
    // Tall enough that the panel's first pull request is far above the ones unlinked.
    await browser.setViewport({ width: 1440, height: 1180 });
    await t3.open(thread);
    await screen.getByRole("button", "Toggle right panel", { exact: true }).tap();
    await screen.getByRole("button", "Linked items L", { exact: true }).tap();
    await screen.getByText("Pull requests", { exact: true }).waitFor();
    await screen.getByText("Pull request 65", { exact: true }).hover();
    for (let step = 0; step < 30; step++) await browser.mouse.wheel(0, 120);
    const listScrollTop = () =>
      browser.evaluate(() => {
        const first = [...document.querySelectorAll("a")].find(
          (link) => link.textContent?.includes("Pull request 61") === true,
        );
        let list = first?.parentElement ?? null;
        while (list && list.scrollHeight <= list.clientHeight + 1) list = list.parentElement;
        return list?.scrollTop ?? -1;
      });
    await screen.getByText("Pull request 106", { exact: true }).hover();
    const before = await listScrollTop();
    await screen.getByRole("button", "Actions for #106", { exact: true }).tap();
    await screen.getByRole("menuitem", "Unlink from thread", { exact: true }).tap();
    await screen.getByText("Pull request 106", { exact: true }).waitFor({ state: "detached" });
    // Focus that the removed row held is recovered on the next animation frame.
    await expect
      .poll(() => browser.evaluate(() => document.activeElement !== document.body))
      .toBe(true);
    await app.screenshot("after-unlink");
    // Only the removed row's height may come off the bottom of the list.
    expect(await listScrollTop(), "The list stays at the pull requests").toBeGreaterThan(
      before - 100,
    );
    // Unlinking from the keyboard hands focus to the row that took the removed one's place.
    for (let step = 0; step < 30; step++) await browser.mouse.wheel(0, 120);
    await screen.getByText("Pull request 105", { exact: true }).hover();
    const beforeKeyboard = await listScrollTop();
    await screen.getByRole("button", "Actions for #105", { exact: true }).tap();
    await browser.keyboard.press("End");
    await browser.keyboard.press("Enter");
    await screen.getByText("Pull request 105", { exact: true }).waitFor({ state: "detached" });
    await expect
      .poll(() => browser.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? ""))
      .toMatch(/^Actions for #10[47]$/);
    await app.screenshot("after-keyboard-unlink");
    expect(await listScrollTop(), "The list stays at the pull requests").toBeGreaterThan(
      beforeKeyboard - 100,
    );
  },
);
