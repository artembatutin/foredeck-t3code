import { describe, expect, it } from "vite-plus/test";

import type { SidebarThreadStatus } from "~/components/Sidebar.logic";
import { m } from "~/i18n/messages";

import {
  THREAD_STATUS_MARKS,
  THREAD_STATUS_WORDS,
  threadStatusMark,
  type ThreadStatusMarkKind,
} from "./index";

const kinds = Object.keys(THREAD_STATUS_MARKS) as ThreadStatusMarkKind[];

// A delivery's marks carry the delivery's own word, never one of a thread's.
const word = (kind: ThreadStatusMarkKind) =>
  kind === "delivery-yours" || kind === "delivery-stage"
    ? `delivery:${kind}`
    : m(THREAD_STATUS_WORDS[kind]);

describe("THREAD_STATUS_MARKS", () => {
  it("never gives two statuses with different words the same icon and tone", () => {
    const shared = kinds.flatMap((a, index) =>
      kinds
        .slice(index + 1)
        .filter(
          (b) =>
            word(a) !== word(b) &&
            THREAD_STATUS_MARKS[a].icon === THREAD_STATUS_MARKS[b].icon &&
            THREAD_STATUS_MARKS[a].className === THREAD_STATUS_MARKS[b].className,
        )
        .map((b) => `${a}/${b}`),
    );
    expect(shared).toEqual([]);
  });

  it("gives Limited, Failed and a blocked delivery each their own icon", () => {
    const icons = new Set(
      (["limited", "failed", "delivery-yours"] as const).map(
        (kind) => THREAD_STATUS_MARKS[kind].icon,
      ),
    );
    expect(icons.size).toBe(3);
  });

  it("draws a running stage from the working family, not Waiting's mark", () => {
    expect(THREAD_STATUS_MARKS["delivery-stage"].icon).not.toBe(THREAD_STATUS_MARKS.waiting.icon);
  });
});

describe("threadStatusMark", () => {
  const base = {
    status: "ready" as SidebarThreadStatus,
    isWoke: false,
    isUnread: false,
    factoryStatus: null,
  };

  it("names a delivery that needs the owner by its word, under the blocked mark", () => {
    expect(
      threadStatusMark({
        ...base,
        status: "waiting",
        factoryStatus: { word: "Blocked", tone: "yours" },
      }),
    ).toEqual({ kind: "delivery-yours", label: "Blocked" });
    expect(threadStatusMark({ ...base, factoryStatus: { word: "Review", tone: "idle" } })).toEqual({
      kind: "delivery-stage",
      label: "Review",
    });
  });

  it("puts a thread's own need before its delivery's", () => {
    expect(
      threadStatusMark({
        ...base,
        status: "limited",
        factoryStatus: { word: "Blocked", tone: "yours" },
      })?.kind,
    ).toBe("limited");
  });

  it("shows Done only for an unseen finish, and nothing for a quiet thread", () => {
    expect(threadStatusMark({ ...base, isUnread: true })?.kind).toBe("done");
    expect(threadStatusMark(base)).toBeNull();
  });
});
