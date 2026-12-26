import { assert, describe, it } from "@effect/vitest";
import { GitCommandError } from "@t3tools/contracts/git";
import * as Effect from "effect/Effect";

import { withGitFailureDiagnostics } from "../../../vcs/GitVcsDriverCore.ts";
import {
  credentialScopeRefusal,
  credentialScopeRefusalOf,
  credentialScopeSentence,
  ghActiveScopes,
  workflowScopeNoteOf,
} from "./credentialScope.ts";

// Git's diagnostic line for GitHub's refusal of a workflow file, as fd-ts0001 blocked on it.
const WORKFLOW_REFUSAL =
  "! [remote rejected] feature/x -> feature/x (refusing to allow an OAuth App to create or update workflow `.github/workflows/ci.yml` without `workflow` scope)";

const pushFailed = (diagnostic: string) =>
  withGitFailureDiagnostics(
    new GitCommandError({
      operation: "GitCore.push",
      command: "git push",
      cwd: "/repo",
      detail: "Git command failed.",
    }),
    { subcommand: "push", diagnostic },
  );

describe("a push refused for a missing token scope", () => {
  it("names the scope, the file that needs it and the command that adds it", () => {
    assert.deepStrictEqual(credentialScopeRefusalOf(pushFailed(WORKFLOW_REFUSAL)), {
      host: "github.com",
      scope: "workflow",
      file: ".github/workflows/ci.yml",
      command: "gh auth refresh -h github.com -s workflow",
    });
  });

  it("reads any other scope GitHub refuses a push without", () => {
    assert.deepStrictEqual(
      credentialScopeRefusal(
        "refusing to allow a Personal Access Token to create or update package without `write:packages` scope",
      ),
      {
        host: "github.com",
        scope: "write:packages",
        command: "gh auth refresh -h github.com -s write:packages",
      },
    );
  });

  it("is found down the causes of the failure that wraps it", () => {
    const wrapped = { _tag: "GitManagerError", cause: pushFailed(WORKFLOW_REFUSAL) };
    assert.strictEqual(credentialScopeRefusalOf(wrapped)?.scope, "workflow");
  });

  it("leaves every other push failure alone", () => {
    assert.isNull(credentialScopeRefusalOf(pushFailed("! [rejected] main -> main (fetch first)")));
    assert.isNull(credentialScopeRefusalOf(new Error("boom")));
  });

  it("says what to run, then Resume", () => {
    const refusal = credentialScopeRefusal(WORKFLOW_REFUSAL);
    assert.isNotNull(refusal);
    if (refusal === null) return;
    assert.strictEqual(
      credentialScopeSentence(refusal),
      "Factory could not open the pull request: github.com refused the push because the credential lacks the `workflow` scope, which .github/workflows/ci.yml needs. Run `gh auth refresh -h github.com -s workflow` on the machine that runs this project, then Resume.",
    );
  });
});

describe("the scopes gh reports", () => {
  const status = (scopes: string | undefined, state = "success") =>
    JSON.stringify({
      hosts: {
        "github.com": [
          { state, active: false, host: "github.com", login: "other", scopes: "workflow" },
          {
            state,
            active: true,
            host: "github.com",
            login: "owner",
            ...(scopes === undefined ? {} : { scopes }),
          },
        ],
      },
    });

  it("are the active account's", () => {
    assert.deepStrictEqual(
      [...(ghActiveScopes(status("admin:public_key, gist, read:org, repo"), "github.com") ?? [])],
      ["admin:public_key", "gist", "read:org", "repo"],
    );
  });

  it("are unknown when gh lists none, fails, or knows no such host", () => {
    assert.isNull(ghActiveScopes(status(undefined), "github.com"));
    assert.isNull(ghActiveScopes(status("repo", "error"), "github.com"));
    assert.isNull(ghActiveScopes(status("repo"), "ghe.example.com"));
    assert.isNull(ghActiveScopes("not json", "github.com"));
  });
});

describe("the note before an author starts", () => {
  const scopes = (held: boolean | null) => ({ holds: () => Effect.succeed(held) });
  const texts = ["Run the tests in CI", "Edit .github/workflows/ci.yml to add the job"];

  it.effect("warns when the item names workflow files and the scope is missing", () =>
    Effect.gen(function* () {
      const note = yield* workflowScopeNoteOf(scopes(false), texts);
      assert.include(note ?? "", "gh auth refresh -h github.com -s workflow");
    }),
  );

  it.effect("says nothing when the scope is held, unknown, or no workflow file is named", () =>
    Effect.gen(function* () {
      assert.isUndefined(yield* workflowScopeNoteOf(scopes(true), texts));
      assert.isUndefined(yield* workflowScopeNoteOf(scopes(null), texts));
      assert.isUndefined(yield* workflowScopeNoteOf(scopes(false), ["Edit src/export.ts"]));
    }),
  );
});
