/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import { beforeEach, expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  dispatch: vi.fn(),
  lookups: new Map<number, PromiseWithResolvers<unknown>>(),
}));

vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ dispatch: state.dispatch }),
  useRoute: () => ({ params: undefined }),
  StackActions: { push: (name: string, params: unknown) => ({ name, params }) },
}));
vi.mock("../state/entities", () => ({ useProjects: () => [], useThreadShell: () => null }));
vi.mock("../state/atom-registry", () => ({ appAtomRegistry: { get: () => new Map() } }));
vi.mock("../state/server", () => ({ environmentServerConfigsAtom: {} }));
vi.mock("../state/pull-requests", () => ({ composerPullRequests: {} }));
vi.mock("../state/use-thread-pr", () => ({
  withKnownPullRequestSummary: (params: unknown) => params,
}));
vi.mock("../lib/openExternalUrl", () => ({ tryOpenWebLink: vi.fn() }));
vi.mock("../lib/pullRequestNavigation", () => ({
  nativePullRequestDestination: () => null,
  pullRequestCandidateForReferenceLink: (url: string) =>
    url.includes("/issues/")
      ? {
          environmentId: "env",
          projectId: "project",
          repository: "o/r",
          number: Number(url.split("/").pop()),
        }
      : null,
}));
vi.mock("../state/use-atom-query-runner", () => ({
  useAtomQueryRunner:
    () =>
    ({ input }: { input: { number: number } }) => {
      const lookup = Promise.withResolvers<unknown>();
      state.lookups.set(input.number, lookup);
      return lookup.promise;
    },
}));

import { tryOpenWebLink } from "../lib/openExternalUrl";
import { useNavigateToPullRequest } from "./useOpenPullRequest";

const context = { environmentId: "env", projectId: "project" };

beforeEach(() => {
  state.dispatch.mockClear();
  state.lookups.clear();
  vi.mocked(tryOpenWebLink).mockClear();
});

it("opens a reference in the app when it names a pull request", async () => {
  const opened = useNavigateToPullRequest()("https://github.com/o/r/issues/7", context);
  state.lookups.get(7)!.resolve({ _tag: "Success", value: {} });
  await opened;
  expect(state.dispatch.mock.calls.map(([action]) => action)).toEqual([
    {
      name: "PullRequest",
      params: { environmentId: "env", projectId: "project", repository: "o/r", number: 7 },
    },
  ]);
  expect(tryOpenWebLink).not.toHaveBeenCalled();
});

it("leaves a reference that names an issue to the browser", async () => {
  const url = "https://github.com/o/r/issues/8";
  const opened = useNavigateToPullRequest()(url, context);
  state.lookups.get(8)!.resolve({ _tag: "Failure" });
  await opened;
  expect(state.dispatch).not.toHaveBeenCalled();
  expect(tryOpenWebLink).toHaveBeenCalledWith(url, "pull-request");
});

it("leaves any other link to the browser without a lookup", async () => {
  const url = "https://example.com/o/r/9";
  await useNavigateToPullRequest()(url, context);
  expect(state.lookups.size).toBe(0);
  expect(tryOpenWebLink).toHaveBeenCalledWith(url, "pull-request");
});

it("keeps the newer reference when an older one's lookup finishes last", async () => {
  const open = useNavigateToPullRequest();
  const first = open("https://github.com/o/r/issues/41", context);
  const second = open("https://github.com/o/r/issues/42", context);
  state.lookups.get(42)!.resolve({ _tag: "Success", value: {} });
  await second;
  state.lookups.get(41)!.resolve({ _tag: "Success", value: {} });
  await first;
  expect(state.dispatch.mock.calls.map(([action]) => action.params.number)).toEqual([42]);
});
