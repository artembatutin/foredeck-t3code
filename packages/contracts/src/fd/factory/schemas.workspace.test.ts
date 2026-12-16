import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  FACTORY_WORKSPACE_REPOSITORIES_MAX,
  FactoryDelivery,
  FactoryProjectSettings,
  FactoryReviewSummary,
  FactoryVerifyReceiptSummary,
} from "./index.ts";

const headSha = "a".repeat(40);
const webHead = "b".repeat(40);
const apiHead = "c".repeat(40);

const pullRequest = { number: 7, url: "https://example.test/web/pull/7" };
const web = {
  path: "web",
  name: "web",
  submodule: false,
  baseBranch: "main",
  changed: true,
  headSha: webHead,
  pullRequest,
  branchCleanup: { local: "kept", remote: "kept", reason: "setting" },
};
const api = {
  path: "",
  name: "api",
  submodule: false,
  baseBranch: "develop",
  changed: false,
  headSha: apiHead,
};
const docs = {
  path: "vendor/docs",
  name: "docs",
  submodule: true,
  baseBranch: "main",
  changed: false,
};

const delivery = (extra: Record<string, unknown> = {}) => ({
  deliveryId: "d-1",
  projectId: "project-1",
  itemRef: { sourceId: "7e2aa85e-9347-44ce-b019-cb8dfd365b20", itemId: "fd-aefabs" },
  childIds: [],
  status: "pr_open",
  rounds: { fix: 0, review: 0 },
  branch: "feature/fd-aefabs",
  threads: {},
  receipts: [],
  reviews: [],
  stageRuns: [],
  pullRequest,
  createdAt: "2026-12-16T09:00:00.000Z",
  updatedAt: "2026-12-16T09:30:00.000Z",
  ...extra,
});

const decodeDelivery = Schema.decodeUnknownSync(FactoryDelivery);
const encodeDelivery = Schema.encodeSync(FactoryDelivery);
const encodeDeliveryExit = Schema.encodeUnknownExit(FactoryDelivery);

describe("FactoryDelivery repositories", () => {
  it("round-trips a delivery across two repositories", () => {
    const payload = delivery({ repositories: [web, api] });
    const decoded = decodeDelivery(payload);
    expect(decoded.repositories).toEqual([web, api]);
    expect(decoded.pullRequest).toEqual(pullRequest);
    expect(encodeDelivery(decoded)).toEqual(payload);
  });

  it("decodes a delivery of one repository, which names none, as before", () => {
    const payload = delivery();
    const decoded = decodeDelivery(payload);
    expect(decoded).not.toHaveProperty("repositories");
    expect(encodeDelivery(decoded)).toEqual(payload);
  });

  it("keeps a submodule with no head commit or pull request yet", () => {
    expect(decodeDelivery(delivery({ repositories: [docs] })).repositories).toEqual([docs]);
  });

  it("leaves out an entry it cannot read without failing the delivery", () => {
    const decoded = decodeDelivery(
      delivery({
        repositories: [web, { ...api, headSha: "abc1234" }, { path: "/abs", name: "x" }],
      }),
    );
    expect(decoded.repositories).toEqual([web]);
    expect(decoded.pullRequest).toEqual(pullRequest);
  });

  it("drops a pull request or branch outcome it cannot read, keeping the repository", () => {
    const decoded = decodeDelivery(
      delivery({ repositories: [{ ...web, pullRequest: { number: 0 }, branchCleanup: 1 }] }),
    );
    const { pullRequest: _pr, branchCleanup: _cleanup, ...bare } = web;
    expect(decoded.repositories).toEqual([bare]);
  });

  it("refuses to encode a list past its bound, so a server has to cut it", () => {
    const repositories = Array.from({ length: FACTORY_WORKSPACE_REPOSITORIES_MAX + 1 }, (_, i) => ({
      ...api,
      path: `repo-${i}`,
    }));
    const full = decodeDelivery(delivery());
    expect(encodeDeliveryExit({ ...full, repositories })._tag).toBe("Failure");
    expect(
      encodeDeliveryExit({
        ...full,
        repositories: repositories.slice(0, FACTORY_WORKSPACE_REPOSITORIES_MAX),
      })._tag,
    ).toBe("Success");
  });
});

describe("a workspace's verify receipt and review findings", () => {
  const receipt = {
    headSha,
    tree: "d".repeat(40),
    startedAt: "2026-12-16T09:00:00.000Z",
    finishedAt: "2026-12-16T09:01:00.000Z",
    code: 0,
    timedOut: false,
    durationMs: 60_000,
  };

  it("round-trips each repository's head commit on a receipt, and reads one without them", () => {
    const decode = Schema.decodeUnknownSync(FactoryVerifyReceiptSummary);
    const encode = Schema.encodeSync(FactoryVerifyReceiptSummary);
    const repositories = [
      { path: "", headSha: apiHead },
      { path: "web", headSha: webHead },
    ];
    const workspace = { ...receipt, repositories };
    expect(encode(decode(workspace))).toEqual(workspace);
    expect(decode(receipt)).not.toHaveProperty("repositories");
    expect(decode({ ...receipt, repositories: [{ path: "web", headSha: "abc" }] })).toEqual(
      receipt,
    );
  });

  it("names the repository a finding's file is in, and reads a finding without one", () => {
    const decode = Schema.decodeUnknownSync(FactoryReviewSummary);
    const encode = Schema.encodeSync(FactoryReviewSummary);
    const finding = {
      id: "no-header",
      severity: "high",
      required: true,
      blocking: true,
      file: "src/export.ts",
      line: 12,
      detail: "The export writes no header row.",
    };
    const review = {
      headSha,
      verdict: "changes-required",
      blocking: true,
      findings: { high: 2, medium: 0, low: 0 },
      reviewedAt: "2026-12-16T09:05:00.000Z",
      details: {
        findings: [{ ...finding, repository: "web" }, finding],
        criteria: [],
        missingEvidence: [],
        omitted: { findings: 0, criteria: 0, missingEvidence: 0 },
      },
    };
    const decoded = decode(review);
    expect(decoded.details?.findings.map((entry) => entry.repository)).toEqual(["web", undefined]);
    expect(decoded.details?.findings[1]).not.toHaveProperty("repository");
    expect(encode(decoded)).toEqual(review);
  });
});

describe("FactoryProjectSettings repositoryMergeOrder", () => {
  const decode = Schema.decodeUnknownSync(FactoryProjectSettings);

  it("decodes settings stored before it existed with an empty order", () => {
    expect(decode({ verifyCommand: { executable: "vp", args: [] } }).repositoryMergeOrder).toEqual(
      [],
    );
  });

  it("keeps repository paths relative to the project folder, and refuses others", () => {
    expect(
      decode({ repositoryMergeOrder: ["api", "", "web/client"] }).repositoryMergeOrder,
    ).toEqual(["api", "", "web/client"]);
    expect(() => decode({ repositoryMergeOrder: ["/abs/api"] })).toThrow();
    expect(() => decode({ repositoryMergeOrder: ["../api"] })).toThrow();
  });
});
