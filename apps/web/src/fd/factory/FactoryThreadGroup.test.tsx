import type { FactoryGroupedThreadLabel as Label } from "@t3tools/client-runtime/fd/factory";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { act, create, type ReactTestRendererJSON } from "react-test-renderer";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

const labels = vi.hoisted(() => new Map<string, Label>());

vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  // GT's testing entry renders the English source with no provider and no React.
  const sourceGT = await (await import("gt-react/testing")).getGT();
  return { ...gt, useGT: () => sourceGT, useMessages: () => gt.mSource };
});

// The groups atom reads each environment's Factory deliveries; this test holds the labels still.
vi.mock("./threadGroups", () => ({
  useFactoryGroupedThreadLabel: (ref: ScopedThreadRef) => labels.get(ref.threadId) ?? null,
  useFactoryThreadGroup: () => null,
  useFactoryThreadGroupOpen: () => ({ open: false, held: false, routeThreadId: null }),
}));

const { FactoryGroupedThreadDescription, FactoryGroupedThreadLabel } =
  await import("./FactoryThreadGroup");

const ENV = EnvironmentId.make("environment-test");
labels.set("reviewer", {
  kind: "review",
  reviewer: null,
  number: 1,
  commit: "1111111",
  ending: "approved",
  blockingFindings: null,
});

const textOf = (node: ReactTestRendererJSON | ReactTestRendererJSON[] | string | null): string =>
  node === null
    ? ""
    : typeof node === "string"
      ? node
      : Array.isArray(node)
        ? node.map(textOf).join("")
        : (node.children ?? []).map(textOf).join("");

function rendered(element: ReactElement) {
  let renderer: ReturnType<typeof create> | undefined;
  act(() => {
    renderer = create(element);
  });
  return textOf(renderer!.toJSON());
}

describe("a grouped thread listed on its own", () => {
  it("says who reviewed what under its title in search, and nothing under another's", () => {
    expect(
      rendered(
        <FactoryGroupedThreadLabel
          id="result-0-factory"
          environmentId={ENV}
          threadId={ThreadId.make("reviewer")}
        />,
      ),
    ).toBe("Code review 1: approved · 1111111");
    expect(
      rendered(
        <FactoryGroupedThreadLabel
          id="result-1-factory"
          environmentId={ENV}
          threadId={ThreadId.make("other")}
        />,
      ),
    ).toBe("");
  });

  it("leads its palette description with the same label", () => {
    const description = (threadId: string) =>
      rendered(
        <FactoryGroupedThreadDescription environmentId={ENV} threadId={ThreadId.make(threadId)}>
          <span>web</span>
        </FactoryGroupedThreadDescription>,
      );
    expect(description("reviewer")).toBe("Code review 1: approved · 1111111·web");
    expect(description("other")).toBe("web");
  });
});
