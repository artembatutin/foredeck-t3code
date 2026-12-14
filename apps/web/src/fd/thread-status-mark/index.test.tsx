import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import type { SidebarThreadStatus } from "~/components/Sidebar.logic";
import { m } from "~/i18n/messages";

import {
  THREAD_STATUS_WORDS,
  ThreadStatusMarkIcon,
  threadStatusMark,
  threadStatusMarkReplacesAge,
} from "./index";

const base = {
  status: "ready" as SidebarThreadStatus,
  isWoke: false,
  isUnread: false,
  factoryStatus: null,
};

describe("an unseen finish", () => {
  it("is the unread dot, named for speech, beside the age rather than a word in its place", () => {
    const mark = threadStatusMark({ ...base, isUnread: true });
    expect(mark?.kind).toBe("unread");
    expect(m(mark!.label)).toBe("Finished, not seen yet");
    expect(threadStatusMarkReplacesAge("unread")).toBe(false);
    expect(Object.values(THREAD_STATUS_WORDS).map((word) => m(word))).not.toContain("Done");
  });

  it("draws a dot, not a check", () => {
    const markup = renderToStaticMarkup(<ThreadStatusMarkIcon kind="unread" />);
    expect(markup).toContain("<circle");
    expect(markup).not.toContain("<path");
  });

  it("shows nothing on a quiet thread", () => {
    expect(threadStatusMark(base)).toBeNull();
  });
});

describe("a status that asks something of the owner", () => {
  it("keeps its word and takes the age's place while it holds, even when the thread is unread", () => {
    const mark = threadStatusMark({ ...base, status: "approval", isUnread: true });
    expect(mark?.kind).toBe("approval");
    expect(m(mark!.label)).toBe("Approval");
    expect(threadStatusMarkReplacesAge("approval")).toBe(true);
    for (const kind of ["input", "failed", "woke", "delivery-yours"] as const) {
      expect(threadStatusMarkReplacesAge(kind)).toBe(true);
    }
  });
});
