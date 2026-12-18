import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { EnvironmentId, type PeerLinkSummary } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { AsyncResult, AtomRegistry } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { peerLinkEnvironment } from "~/state/peerLinks";
import { render } from "../../../test/render";
import { LinkedEnvironmentsSettings } from "./LinkedEnvironmentsSettings";

const hostId = EnvironmentId.make("mac");
const vmLink: PeerLinkSummary = {
  environmentId: EnvironmentId.make("vm"),
  label: "boat-task",
  urls: ["http://boat-task.example.ts.net:3773"],
  access: "full-access",
  linkedAt: DateTime.makeUnsafe("2026-11-01T00:00:00.000Z"),
  expiresAt: DateTime.makeUnsafe("2099-01-01T00:00:00.000Z"),
  lastReachedAt: null,
  lastError: null,
  status: "reachable",
};

// What the host's `peerLinks.list` answers. The CLI and agents link machines without this client.
const server = vi.hoisted(() => ({
  links: [] as Array<PeerLinkSummary>,
  started: 0,
  interrupted: 0,
  failures: 0,
  answer: Promise.resolve(),
}));

function setup() {
  server.links = [];
  server.started = 0;
  server.interrupted = 0;
  server.failures = 0;
  server.answer = Promise.resolve();
}

vi.mock(import("~/state/peerLinks"), async (original) => {
  const actual = await original();
  const { Atom: AtomModule } = await import("effect/reactivity");
  const EffectModule = await import("effect/Effect");
  const SchemaModule = await import("effect/Schema");
  class HostUnreachable extends SchemaModule.TaggedError<HostUnreachable>()("HostUnreachable", {
    message: SchemaModule.String,
  }) {}
  // The real list query's options: stale-while-revalidate, revalidating only when it is built.
  const list = AtomModule.make(
    EffectModule.gen(function* () {
      server.started += 1;
      yield* EffectModule.promise(() => server.answer);
      if (server.failures > 0) {
        server.failures -= 1;
        return yield* new HostUnreachable({ message: "Host unreachable" });
      }
      return { links: [...server.links] };
    }).pipe(
      EffectModule.onInterrupt(() =>
        EffectModule.sync(() => {
          server.interrupted += 1;
        }),
      ),
    ),
  ).pipe(AtomModule.swr({ staleTime: 10_000, revalidateOnMount: true }));
  const denied = AtomModule.make(false);
  return {
    ...actual,
    peerLinkEnvironment: {
      ...actual.peerLinkEnvironment,
      list: (() => list) as never,
      link: { ...actual.peerLinkEnvironment.link, permissionAtom: () => denied },
      unlink: { ...actual.peerLinkEnvironment.unlink, permissionAtom: () => denied },
    },
  };
});

/** Stands in for the chat composer, which reads the same list while a thread is open. */
function ComposerReader() {
  const result = useAtomValue(peerLinkEnvironment.list({ environmentId: hostId, input: {} }));
  return AsyncResult.isSuccess(result) ? <p>Composer loaded</p> : null;
}

describe("LinkedEnvironmentsSettings", () => {
  it("shows a link made elsewhere while the composer keeps the list loaded", async () => {
    setup();
    const registry = AtomRegistry.make();
    using _registry = { [Symbol.dispose]: () => registry.dispose() };
    await using composer = await render(
      <RegistryContext.Provider value={registry}>
        <ComposerReader />
      </RegistryContext.Provider>,
    );
    await expect.element(composer.getByText("Composer loaded")).toBeVisible();

    server.links = [vmLink];
    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <LinkedEnvironmentsSettings
          environmentId={hostId}
          environmentLabel={null}
          isSearchTarget={false}
        />
      </RegistryContext.Provider>,
    );

    await expect.element(screen.getByRole("heading", { name: "boat-task" })).toBeVisible();
  });

  it("leaves a list that is still loading to answer", async () => {
    setup();
    // useLiveRefresh remembers each view's last read across mounts, so this view gets its own host.
    const loadingHostId = EnvironmentId.make("mac-loading");
    let answer = () => {};
    server.answer = new Promise((resolve) => {
      answer = resolve;
    });
    server.links = [vmLink];
    const registry = AtomRegistry.make();
    using _registry = { [Symbol.dispose]: () => registry.dispose() };
    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <LinkedEnvironmentsSettings
          environmentId={loadingHostId}
          environmentLabel={null}
          isSearchTarget={false}
        />
      </RegistryContext.Provider>,
    );
    await expect.element(screen.getByRole("status")).toBeVisible();

    answer();
    await expect.element(screen.getByRole("heading", { name: "boat-task" })).toBeVisible();
    expect(server).toMatchObject({ started: 1, interrupted: 0 });
  });

  it("reads a list that failed to load again from its Retry button", async () => {
    setup();
    const retryHostId = EnvironmentId.make("mac-retry");
    server.failures = 1;
    server.links = [vmLink];
    const registry = AtomRegistry.make();
    using _registry = { [Symbol.dispose]: () => registry.dispose() };
    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <LinkedEnvironmentsSettings
          environmentId={retryHostId}
          environmentLabel={null}
          isSearchTarget={false}
        />
      </RegistryContext.Provider>,
    );
    await expect.element(screen.getByText("Could not load linked environments")).toBeVisible();
    await expect.element(screen.getByText("Host unreachable")).toBeVisible();

    await screen.getByRole("button", { name: "Retry" }).click();

    await expect.element(screen.getByRole("heading", { name: "boat-task" })).toBeVisible();
    await expect
      .element(screen.getByText("Could not load linked environments"))
      .not.toBeInTheDocument();
    expect(server.started).toBe(2);
  });

  it("shows the error again with Retry when a retry fails too", async () => {
    setup();
    const failingHostId = EnvironmentId.make("mac-failing");
    server.failures = 2;
    const registry = AtomRegistry.make();
    using _registry = { [Symbol.dispose]: () => registry.dispose() };
    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <LinkedEnvironmentsSettings
          environmentId={failingHostId}
          environmentLabel={null}
          isSearchTarget={false}
        />
      </RegistryContext.Provider>,
    );
    await screen.getByRole("button", { name: "Retry" }).click();

    await expect.poll(() => server.started).toBe(2);
    await expect.element(screen.getByText("Could not load linked environments")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Retry" })).toBeEnabled();
    await expect.element(screen.getByRole("status")).not.toBeInTheDocument();
  });

  it("keeps links already listed on screen when a later read fails", async () => {
    setup();
    const listedHostId = EnvironmentId.make("mac-listed");
    server.links = [vmLink];
    const registry = AtomRegistry.make();
    using _registry = { [Symbol.dispose]: () => registry.dispose() };
    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <LinkedEnvironmentsSettings
          environmentId={listedHostId}
          environmentLabel={null}
          isSearchTarget={false}
        />
      </RegistryContext.Provider>,
    );
    await expect.element(screen.getByRole("heading", { name: "boat-task" })).toBeVisible();

    server.failures = 1;
    registry.refresh(peerLinkEnvironment.list({ environmentId: listedHostId, input: {} }));

    await expect.element(screen.getByText("Could not load linked environments")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Retry" })).toBeEnabled();
    await expect.element(screen.getByRole("heading", { name: "boat-task" })).toBeVisible();
  });

  it("disables Retry while the list is read again", async () => {
    setup();
    const pendingHostId = EnvironmentId.make("mac-pending");
    server.failures = 1;
    const registry = AtomRegistry.make();
    using _registry = { [Symbol.dispose]: () => registry.dispose() };
    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <LinkedEnvironmentsSettings
          environmentId={pendingHostId}
          environmentLabel={null}
          isSearchTarget={false}
        />
      </RegistryContext.Provider>,
    );
    const retry = screen.getByRole("button", { name: "Retry" });
    await expect.element(retry).toBeEnabled();
    let answer = () => {};
    server.answer = new Promise((resolve) => {
      answer = resolve;
    });
    server.links = [vmLink];

    await retry.click();

    await expect.element(retry).toBeDisabled();
    answer();
    await expect.element(screen.getByRole("heading", { name: "boat-task" })).toBeVisible();
  });
});
