import { describe, expect, it } from "vite-plus/test";
import { reviewRequestBlocker } from "./pullRequestReviewRequestBlocker";

const openPr = {
  state: "open",
  capabilities: { reviewers: { request: true } },
  viewerPermissions: { requestReviewers: true },
};
const ready = { pr: openPr, connected: true, canWrite: true };

describe("reviewRequestBlocker", () => {
  it("names nothing while the pull request is loading", () => {
    expect(reviewRequestBlocker({ pr: undefined, connected: false, canWrite: false })).toBeNull();
    expect(reviewRequestBlocker({ ...ready, pr: null })).toBeNull();
  });

  it("asks to reconnect before anything else", () => {
    expect(reviewRequestBlocker({ ...ready, connected: false })).toBe("reconnect");
    expect(
      reviewRequestBlocker({
        pr: { ...openPr, state: "closed" },
        connected: false,
        canWrite: false,
      }),
    ).toBe("reconnect");
  });

  it("names the device when it may not change source control", () => {
    expect(reviewRequestBlocker({ ...ready, canWrite: false })).toBe("device");
  });

  it("names a closed or merged pull request", () => {
    expect(reviewRequestBlocker({ ...ready, pr: { ...openPr, state: "closed" } })).toBe("not-open");
    expect(reviewRequestBlocker({ ...ready, pr: { ...openPr, state: "merged" } })).toBe("not-open");
  });

  it("names a provider without review requests", () => {
    expect(
      reviewRequestBlocker({
        ...ready,
        pr: { ...openPr, capabilities: { reviewers: { request: false } } },
      }),
    ).toBe("provider");
  });

  it("names the repository permission", () => {
    expect(
      reviewRequestBlocker({
        ...ready,
        pr: { ...openPr, viewerPermissions: { requestReviewers: false } },
      }),
    ).toBe("repository");
  });

  it("names nothing when requesting is allowed", () => {
    expect(reviewRequestBlocker(ready)).toBeNull();
  });
});
