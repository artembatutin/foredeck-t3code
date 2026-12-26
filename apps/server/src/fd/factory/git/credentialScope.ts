import { GitCommandError } from "@t3tools/contracts/git";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as ProcessRunner from "../../../processRunner.ts";
import { gitFailureDiagnosticsOf } from "../../../vcs/GitVcsDriverCore.ts";
import type { FactoryCredentialScope } from "../pipeline/state.ts";

const isGitCommandError = Schema.is(GitCommandError);

// GitHub's refusal, as git prints it from the remote: "refusing to allow an OAuth App to create or
// update workflow `.github/workflows/ci.yml` without `workflow` scope".
const SCOPE_REFUSAL = /refusing to allow .*? without [`'"]?([a-z][a-z0-9:_-]*)[`'"]? scope/i;
const REFUSED_FILE = /(?:create or update|update|create) \w+ [`'"]?([^\s`'"]+)[`'"]? without/i;
// Workflow files GitHub runs; editing any of them takes the `workflow` scope.
const WORKFLOW_PATH = /(?:^|[\s`'"(/])\.github\/workflows\//;

const GITHUB_HOST = "github.com";

/** The command that adds `scope` to the GitHub CLI's credential for `host`. */
const refreshCommand = (host: string, scope: string) => `gh auth refresh -h ${host} -s ${scope}`;

/** Git's own words for each failure down `error`'s causes: its diagnostic line, then its detail. */
const saidOf = (error: unknown): ReadonlyArray<string> => {
  const said: Array<string> = [];
  let link: unknown = error;
  for (let depth = 0; depth < 10 && typeof link === "object" && link !== null; depth += 1) {
    if (isGitCommandError(link)) {
      const diagnostic = gitFailureDiagnosticsOf(link)?.diagnostic;
      if (diagnostic !== undefined) said.push(diagnostic);
      said.push(link.detail);
    } else if ("detail" in link && typeof link.detail === "string") {
      said.push(link.detail);
    }
    link = "cause" in link ? link.cause : undefined;
  }
  return said;
};

/** The scope refusal `text` holds, for a push to `host`; null for any other text. */
export const credentialScopeRefusal = (
  text: string,
  host: string = GITHUB_HOST,
): FactoryCredentialScope | null => {
  const refused = SCOPE_REFUSAL.exec(text);
  const scope = refused?.[1];
  if (refused === null || scope === undefined) return null;
  const file = REFUSED_FILE.exec(refused[0])?.[1];
  return {
    host,
    scope,
    ...(file === undefined ? {} : { file }),
    command: refreshCommand(host, scope),
  };
};

/** The scope refusal of a failed push, read down its causes; null for any other failure. */
export const credentialScopeRefusalOf = (error: unknown): FactoryCredentialScope | null => {
  for (const said of saidOf(error)) {
    const refusal = credentialScopeRefusal(said);
    if (refusal !== null) return refusal;
  }
  return null;
};

/** A blocked push's reason: what the forge refused, then the command that fixes it. */
export const credentialScopeSentence = ({ host, scope, file, command }: FactoryCredentialScope) =>
  `Factory could not open the pull request: ${host} refused the push because the credential lacks the \`${scope}\` scope${file === undefined ? "" : `, which ${file} needs`}. Run \`${command}\` on the machine that runs this project, then Resume.`;

/** A delivery's note when its item or plan names workflow files and the credential cannot push them. */
export const workflowScopeNote = (host: string = GITHUB_HOST) =>
  `This item names files under .github/workflows/, and the credential for ${host} lacks the \`workflow\` scope, so the push will be refused. Run \`${refreshCommand(host, "workflow")}\` before the pull request opens.`;

/**
 * Asks the forge whether the credential pushes use holds a token scope: true or false when it
 * says, null when it cannot be asked. The default asks nothing, so it never holds a delivery up.
 */
interface ForgeScopes {
  readonly holds: (host: string, scope: string) => Effect.Effect<boolean | null>;
}

export class FactoryForgeScopes extends Context.Reference<ForgeScopes>(
  "t3/fd/factory/FactoryForgeScopes",
  {
    defaultValue: () => ({ holds: () => Effect.succeed(null) }),
  },
) {}

/**
 * An author launch's note when `texts` (its item and plan) name a file under `.github/workflows/`
 * and the forge reports the credential lacks the `workflow` scope that pushing one takes.
 * Undefined otherwise, and when the forge cannot say.
 */
export const workflowScopeNoteOf = Effect.fn("FactoryForgeScopes.workflowScopeNoteOf")(function* (
  scopes: ForgeScopes,
  texts: ReadonlyArray<string>,
) {
  if (!texts.some((text) => WORKFLOW_PATH.test(text))) return undefined;
  return (yield* scopes.holds(GITHUB_HOST, "workflow")) === false
    ? workflowScopeNote(GITHUB_HOST)
    : undefined;
});

const GhAuthStatus = Schema.fromJsonString(
  Schema.Struct({
    hosts: Schema.Record(
      Schema.String,
      Schema.Array(
        Schema.Struct({
          active: Schema.optionalKey(Schema.Boolean),
          state: Schema.optionalKey(Schema.String),
          scopes: Schema.optionalKey(Schema.String),
        }),
      ),
    ),
  }),
);
const decodeGhAuthStatus = Schema.decodeUnknownOption(GhAuthStatus);

/**
 * The scopes `gh auth status --json hosts` reports for the active account on `host`; null when it
 * names none, such as a fine-grained token, which has no scopes to list.
 */
export const ghActiveScopes = (stdout: string, host: string): ReadonlySet<string> | null => {
  const status = decodeGhAuthStatus(stdout);
  if (status._tag === "None") return null;
  const accounts = status.value.hosts[host] ?? [];
  const active = accounts.find((account) => account.active === true) ?? accounts[0];
  if (active === undefined || active.state !== "success" || active.scopes === undefined) {
    return null;
  }
  const scopes = active.scopes
    .split(",")
    .map((scope) => scope.trim())
    .filter((scope) => scope.length > 0);
  return scopes.length === 0 ? null : new Set(scopes);
};

/** Whether `held` covers `scope`; GitHub's `repo` and `admin:org` hold their sub-scopes too. */
const covers = (held: ReadonlySet<string>, scope: string) =>
  held.has(scope) || [...held].some((parent) => scope.startsWith(`${parent}:`));

/** `FactoryForgeScopes` read from the GitHub CLI the server's git pushes through. */
export const layerGitHubCli = Layer.effect(
  FactoryForgeScopes,
  Effect.gen(function* () {
    const processes = yield* ProcessRunner.ProcessRunner;
    const holds = Effect.fn("FactoryForgeScopes.holds")((host: string, scope: string) =>
      processes
        .run({
          command: "gh",
          args: ["auth", "status", "--hostname", host, "--json", "hosts"],
          timeout: "15 seconds",
        })
        .pipe(
          Effect.map(({ stdout }) => {
            const held = ghActiveScopes(stdout, host);
            return held === null ? null : covers(held, scope);
          }),
          Effect.catchCause((cause) =>
            Effect.logWarning("factory could not read the forge's token scopes", cause).pipe(
              Effect.as(null),
            ),
          ),
        ),
    );
    return { holds } satisfies ForgeScopes;
  }),
);
