import {
  SourceControlProviderKind,
  type SourceControlProviderDiscoveryItem,
  type VcsStatusResult,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import { resolveAutoFeatureBranchName } from "@t3tools/shared/git";
import { assert, describe, it } from "vite-plus/test";
import {
  buildMenuItems,
  type DefaultBranchConfirmableAction,
  hasChangesToShow,
  hasUsableGitMenuContent,
  requiresDefaultBranchConfirmation,
  resolveChangesTotals,
  resolveDefaultBranchActionDialogCopy,
  resolveFeatureBranchUnavailableReason,
  resolveLiveThreadBranchUpdate,
  resolveQuickAction,
  getMenuActionDisabledReason,
  getPublishProviderReadiness,
} from "./GitActionsControl.logic";

function status(overrides: Partial<VcsStatusResult> = {}): VcsStatusResult {
  return {
    isRepo: true,
    hasPrimaryRemote: true,
    isDefaultRef: false,
    refName: "feature/test",
    hasWorkingTreeChanges: false,
    workingTree: {
      files: [],
      insertions: 0,
      deletions: 0,
    },
    hasUpstream: true,
    aheadCount: 0,
    behindCount: 0,
    pr: null,
    ...overrides,
  };
}

function pushDisabledReason(gitStatus: VcsStatusResult): string | null {
  const item = buildMenuItems(gitStatus, false).find((menuItem) => menuItem.id === "push");
  assert.isDefined(item);
  return getMenuActionDisabledReason({ item, gitStatus, isBusy: false, hasPrimaryRemote: true });
}

describe("when: ref is clean, ahead, and has an open PR", () => {
  it("resolveQuickAction prefers push", () => {
    const quick = resolveQuickAction(
      status({
        aheadCount: 3,
        pr: {
          number: 13,
          title: "Open PR",
          url: "https://example.com/pr/13",
          baseRef: "main",
          headRef: "feature/test",
          state: "open",
        },
      }),
      false,
    );
    assert.deepInclude(quick, { kind: "run_action", action: "push", label: "Push" });
  });
});

describe("when: ref is clean, up to date, and has no open PR", () => {
  it("enables create PR when synced with upstream but ahead of default, even with local changes", () => {
    const syncedFeature = status({
      aheadCount: 0,
      behindCount: 0,
      aheadOfDefaultCount: 1,
      pr: null,
    });

    const quick = resolveQuickAction(syncedFeature, false);
    assert.deepInclude(quick, {
      label: "Create PR",
      disabled: false,
      kind: "run_action",
      action: "create_pr",
    });

    const items = buildMenuItems(syncedFeature, false);
    assert.equal(items.find((item) => item.id === "pr")?.disabled, false);

    const dirtyFeature = { ...syncedFeature, hasWorkingTreeChanges: true };
    assert.equal(
      buildMenuItems(dirtyFeature, false).find((item) => item.id === "pr")?.disabled,
      false,
    );
    assert.equal(pushDisabledReason(dirtyFeature), "No local commits to push.");
  });

  it("offers the actions menu only when something in it is usable", () => {
    const hasContent = (
      gitStatus: VcsStatusResult,
      overrides: Partial<Parameters<typeof hasUsableGitMenuContent>[0]> = {},
    ) =>
      hasUsableGitMenuContent({
        menuItems: buildMenuItems(gitStatus, false, gitStatus.hasPrimaryRemote),
        canWriteSourceControl: true,
        canPublishRepository: false,
        hasNotice: false,
        ...overrides,
      });
    const clean = status();
    const dirty = status({ hasWorkingTreeChanges: true });

    assert.isFalse(hasContent(clean));
    assert.isTrue(hasContent(dirty));
    assert.isTrue(hasContent(status({ aheadCount: 1 })));
    assert.isFalse(hasContent(dirty, { canWriteSourceControl: false }));
    assert.isTrue(hasContent(status({ hasPrimaryRemote: false }), { canPublishRepository: true }));
    assert.isTrue(hasContent(clean, { hasNotice: true }));
  });
});

describe("when: on default ref without open PR", () => {
  it("resolveQuickAction returns commit and push when local changes exist", () => {
    const quick = resolveQuickAction(
      status({ refName: "main", hasWorkingTreeChanges: true }),
      false,
      true,
    );
    assert.deepInclude(quick, {
      kind: "run_action",
      action: "commit_push",
      label: "Commit & push",
      disabled: false,
    });
  });

  it("resolveQuickAction pushes without committing when the tree is clean and ahead", () => {
    const withUpstream = resolveQuickAction(
      status({ refName: "main", aheadCount: 1 }),
      false,
      true,
    );
    assert.deepInclude(withUpstream, { kind: "run_action", action: "push", label: "Push" });

    const withoutUpstream = resolveQuickAction(
      status({ refName: "main", aheadCount: 1, hasUpstream: false }),
      false,
      true,
    );
    assert.deepInclude(withoutUpstream, { kind: "run_action", action: "push", label: "Push" });
  });

  it("offers a feature branch only to actions that commit the changes", () => {
    const reason = (action: DefaultBranchConfirmableAction, hasWorkingTreeChanges: boolean) =>
      resolveFeatureBranchUnavailableReason({
        action,
        branchName: "main",
        hasWorkingTreeChanges,
        threadBranchCanFollow: true,
      });
    assert.isNull(reason("commit_push", true));
    assert.isNull(reason("commit_push_pr", true));
    assert.isNotNull(reason("commit_push", false));
    assert.isNotNull(reason("push", true));
    assert.isNotNull(reason("create_pr", true));
  });

  it("says the connection cannot change the thread's branch before the other reasons", () => {
    const reason = (hasWorkingTreeChanges: boolean, threadBranchCanFollow: boolean) =>
      resolveFeatureBranchUnavailableReason({
        action: "commit_push",
        branchName: "main",
        hasWorkingTreeChanges,
        threadBranchCanFollow,
      });
    const cannotFollow = "This connection cannot change the thread's branch.";
    assert.equal(reason(true, false), cannotFollow);
    assert.isNull(reason(true, true));
    assert.equal(reason(false, false), cannotFollow);
  });
});

describe("when: local changes are behind upstream", () => {
  it("keeps the commit action available without pushing, with or without an open PR", () => {
    const behind = status({ hasWorkingTreeChanges: true, behindCount: 2 });
    const commit = {
      label: "Commit",
      disabled: false,
      kind: "run_action",
      action: "commit",
    } as const;
    assert.deepEqual(resolveQuickAction(behind, false), commit);
    assert.equal(
      pushDisabledReason({ ...behind, aheadCount: 1 }),
      "Branch is behind upstream. Pull/rebase before pushing.",
    );
    assert.deepEqual(
      resolveQuickAction(
        {
          ...behind,
          pr: {
            number: 13,
            title: "Open PR",
            url: "https://example.com/pr/13",
            baseRef: "main",
            headRef: "feature/test",
            state: "open",
          },
        },
        false,
      ),
      commit,
    );
  });
});

describe("when: ref has no upstream configured", () => {
  it("resolveQuickAction runs push and create PR when no upstream and commits are ahead", () => {
    const quick = resolveQuickAction(
      status({
        hasUpstream: false,
        aheadCount: 2,
        pr: null,
      }),
      false,
    );
    assert.deepInclude(quick, {
      kind: "run_action",
      action: "create_pr",
      label: "Push & create PR",
      disabled: false,
    });
  });

  it("resolveQuickAction publishes when no origin remote exists", () => {
    const quick = resolveQuickAction(
      status({
        hasUpstream: false,
        aheadCount: 2,
        pr: null,
      }),
      false,
      false,
      false,
    );
    assert.deepEqual(quick, {
      kind: "open_publish",
      label: "Publish repository",
      disabled: false,
    });
  });
});

describe("when: the ref is on GitLab", () => {
  const gitLab = {
    sourceControlProvider: {
      kind: SourceControlProviderKind.make("gitlab"),
      name: "GitLab",
      baseUrl: "https://gitlab.com",
    },
  };

  it("names merge requests in actions and the default-ref dialog", () => {
    const ahead = status({ ...gitLab, hasUpstream: false, aheadCount: 2 });
    assert.equal(resolveQuickAction(ahead, false).label, "Push & create MR");
    assert.equal(
      resolveQuickAction(status({ ...gitLab, hasWorkingTreeChanges: true }), false).label,
      "Commit, push & MR",
    );
    assert.equal(buildMenuItems(ahead, false).find((item) => item.id === "pr")?.label, "Create MR");

    const copy = resolveDefaultBranchActionDialogCopy({
      action: "create_pr",
      branchName: "main",
      includesCommit: false,
      terminology: sourceControlClients.get("gitlab").changeRequest,
    });
    assert.equal(copy.title, "Push & create MR from default ref?");
    assert.include(copy.description, "create a merge request on");
  });
});

describe("requiresDefaultBranchConfirmation", () => {
  it("requires confirmation for push actions on default ref", () => {
    assert.isFalse(requiresDefaultBranchConfirmation("commit", true));
    assert.isTrue(requiresDefaultBranchConfirmation("push", true));
    assert.isTrue(requiresDefaultBranchConfirmation("create_pr", true));
    assert.isTrue(requiresDefaultBranchConfirmation("commit_push", true));
    assert.isTrue(requiresDefaultBranchConfirmation("commit_push_pr", true));
    assert.isFalse(requiresDefaultBranchConfirmation("commit_push", false));
    assert.isFalse(requiresDefaultBranchConfirmation("push", false));
  });
});

describe("resolveLiveThreadBranchUpdate", () => {
  it("returns a branch update when live git status differs from stored thread metadata", () => {
    const update = resolveLiveThreadBranchUpdate({
      threadBranch: "feature/old-ref",
      gitStatus: status({ refName: "effect-atom" }),
    });

    assert.deepEqual(update, {
      branch: "effect-atom",
    });
  });

  it("returns null when git status is detached HEAD but the thread already has a ref", () => {
    const update = resolveLiveThreadBranchUpdate({
      threadBranch: "effect-atom",
      gitStatus: status({ refName: null }),
    });

    assert.equal(update, null);
  });

  it("does not regress a semantic thread ref back to a temporary worktree ref", () => {
    const update = resolveLiveThreadBranchUpdate({
      threadBranch: "t3code/github-query-rate-limit",
      gitStatus: status({ refName: "t3code/bda76797" }),
    });

    assert.equal(update, null);
  });
});

describe("resolveAutoFeatureBranchName", () => {
  it("increments suffix when the preferred ref name already exists", () => {
    const ref = resolveAutoFeatureBranchName(
      ["main", "feature/fix-toast-copy", "feature/fix-toast-copy-2"],
      "fix toast copy",
    );
    assert.equal(ref, "feature/fix-toast-copy-3");
  });

  it("treats existing ref names as case-insensitive for collision checks", () => {
    const ref = resolveAutoFeatureBranchName(["Feature/Ticket-1"], "feature/ticket-1");
    assert.equal(ref, "feature/ticket-1-2");
  });
});

describe("resolveChangesTotals", () => {
  it("does not let an empty branchChanges hide a dirty working tree", () => {
    assert.deepInclude(
      resolveChangesTotals(
        status({
          hasWorkingTreeChanges: true,
          branchChanges: { baseRef: "main", insertions: 0, deletions: 0 },
          workingTree: {
            files: [
              { path: "a.ts", insertions: 4, deletions: 1 },
              { path: "README.md", insertions: 1, deletions: 0 },
            ],
            insertions: 5,
            deletions: 1,
          },
        }),
      ),
      {
        insertions: 5,
        deletions: 1,
        breakdown: {
          code: { additions: 4, deletions: 1 },
          tests: { additions: 0, deletions: 0 },
          mocks: { additions: 0, deletions: 0 },
          generated: { additions: 0, deletions: 0 },
          docs: { additions: 1, deletions: 0 },
        },
      },
    );
  });

  it("keeps non-zero branchChanges over the working tree", () => {
    assert.deepEqual(
      resolveChangesTotals(
        status({
          branchChanges: { baseRef: "origin/master", insertions: 20, deletions: 3 },
          workingTree: {
            files: [{ path: "a.ts", insertions: 1, deletions: 0 }],
            insertions: 1,
            deletions: 0,
          },
        }),
      ),
      { insertions: 20, deletions: 3, baseRef: "origin/master", breakdown: null },
    );
  });

  it("uses the panel's branch comparison when it has file stats", () => {
    const dirty = status({
      branchChanges: { baseRef: "main", insertions: 20, deletions: 3 },
    });
    const source = {
      id: "branch-range",
      kind: "branch-range",
      title: "Changes vs release",
      baseRef: "release",
      headRef: "feature/test",
      diff: "",
      diffHash: "hash",
      truncated: false,
    } as const;
    assert.deepEqual(
      resolveChangesTotals(dirty, {
        ...source,
        files: [
          { path: "a.ts", previousPath: null, additions: 4, deletions: 1 },
          { path: "a.test.ts", previousPath: null, additions: 2, deletions: 0 },
        ],
      }),
      {
        insertions: 6,
        deletions: 1,
        baseRef: "release",
        breakdown: {
          code: { additions: 4, deletions: 1 },
          tests: { additions: 2, deletions: 0 },
          mocks: { additions: 0, deletions: 0 },
          generated: { additions: 0, deletions: 0 },
          docs: { additions: 0, deletions: 0 },
        },
      },
    );
    assert.deepEqual(resolveChangesTotals(dirty, source), {
      insertions: 20,
      deletions: 3,
      baseRef: "main",
      breakdown: null,
    });
  });

  it("falls back to the working tree when branchChanges is omitted", () => {
    assert.deepInclude(
      resolveChangesTotals(
        status({
          workingTree: {
            files: [{ path: "a.ts", insertions: 2, deletions: 0 }],
            insertions: 2,
            deletions: 0,
          },
        }),
      ),
      { insertions: 2, deletions: 0 },
    );
  });
});

describe("hasChangesToShow", () => {
  const branchRange = {
    id: "branch-range",
    kind: "branch-range",
    title: "Changes vs main",
    baseRef: "main",
    headRef: "feature/test",
    diff: "",
    diffHash: "hash",
    truncated: false,
  } as const;
  const dirtyTree = {
    hasWorkingTreeChanges: true,
    workingTree: {
      files: [{ path: "a.ts", insertions: 2, deletions: 1 }],
      insertions: 2,
      deletions: 1,
    },
  };

  it("hides a clean tree with no branchChanges", () => {
    assert.isFalse(hasChangesToShow(status()));
  });

  it("hides a branch with no changes against its base", () => {
    assert.isFalse(
      hasChangesToShow(status({ branchChanges: { baseRef: "main", insertions: 0, deletions: 0 } })),
    );
  });

  it("hides a clean tree whose branch preview lists no files", () => {
    assert.isFalse(hasChangesToShow(status(), { ...branchRange, files: [] }));
  });

  it("hides while status has not loaded", () => {
    assert.isFalse(hasChangesToShow(null));
    assert.isFalse(hasChangesToShow(undefined));
  });

  it("shows a dirty working tree, even when the branch preview lists no files", () => {
    assert.isTrue(hasChangesToShow(status(dirtyTree)));
    assert.isTrue(hasChangesToShow(status(dirtyTree), { ...branchRange, files: [] }));
  });

  it("shows branch changes with lines", () => {
    assert.isTrue(
      hasChangesToShow(status({ branchChanges: { baseRef: "main", insertions: 3, deletions: 0 } })),
    );
  });

  it("shows a working-tree file with no line changes", () => {
    assert.isTrue(
      hasChangesToShow(
        status({
          hasWorkingTreeChanges: true,
          workingTree: {
            files: [{ path: "empty.txt", insertions: 0, deletions: 0 }],
            insertions: 0,
            deletions: 0,
          },
        }),
      ),
    );
  });

  it("shows a branch preview file with no line changes", () => {
    assert.isTrue(
      hasChangesToShow(status(), {
        ...branchRange,
        files: [{ path: "logo.png", previousPath: null, additions: 0, deletions: 0 }],
      }),
    );
  });
});

describe("getPublishProviderReadiness", () => {
  const github = SourceControlProviderKind.make("github");
  const signedInGithub: SourceControlProviderDiscoveryItem = {
    kind: github,
    label: "GitHub",
    status: "available",
    version: Option.none(),
    installHint: "Install GitHub CLI",
    detail: Option.none(),
    auth: {
      status: "authenticated",
      account: Option.none(),
      host: Option.none(),
      detail: Option.none(),
    },
  };

  it("marks an undiscovered provider as checking, with no hint, while the first scan runs", () => {
    assert.deepStrictEqual(
      getPublishProviderReadiness({ provider: github, sourceControlProviders: [], checking: true }),
      { ready: false, checking: true, hint: null },
    );
  });

  it("tells the user to rescan an undiscovered provider once the scan has answered", () => {
    assert.deepStrictEqual(
      getPublishProviderReadiness({
        provider: github,
        sourceControlProviders: [],
        checking: false,
      }),
      {
        ready: false,
        checking: false,
        hint: "Provider status unavailable. Open Settings -> Source control and rescan.",
      },
    );
  });

  it("answers ready for a discovered, available, signed-in provider whether or not it is checking", () => {
    for (const checking of [true, false]) {
      assert.deepStrictEqual(
        getPublishProviderReadiness({
          provider: github,
          sourceControlProviders: [signedInGithub],
          checking,
        }),
        { ready: true, checking: false, hint: null },
      );
    }
  });
});
