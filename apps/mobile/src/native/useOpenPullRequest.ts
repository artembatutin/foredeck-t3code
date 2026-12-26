import { useNavigation, useRoute, StackActions } from "@react-navigation/native";
import {
  nativePullRequestDestination,
  pullRequestCandidateForReferenceLink,
} from "../lib/pullRequestNavigation";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useProjects, useThreadShell } from "../state/entities";
import { tryOpenWebLink } from "../lib/openExternalUrl";
import { appAtomRegistry } from "../state/atom-registry";
import { environmentServerConfigsAtom } from "../state/server";
import { composerPullRequests } from "../state/pull-requests";
import { useAtomQueryRunner } from "../state/use-atom-query-runner";
import { withKnownPullRequestSummary } from "../state/use-thread-pr";

let linkNavigationId = 0;
const nextLinkNavigationId = () => ++linkNavigationId;

// Only the newest press may navigate once its lookups return, so a slow older one cannot cover it.
let latestPress = 0;
function takeLatestPress(): () => boolean {
  const press = ++latestPress;
  return () => press === latestPress;
}

type PullRequestContext = { readonly environmentId: string; readonly projectId: string };

// Avoid useRoute so layouts without route context can open any thread's pull requests.
export function useNavigateToPullRequest(options?: { readonly replace?: boolean }) {
  const navigation = useNavigation();
  const projects = useProjects();
  const replace = options?.replace;
  const readPreview = useAtomQueryRunner(composerPullRequests.preview, {
    reportFailure: false,
    reportDefect: false,
  });
  return async (url: string, context: PullRequestContext | null) => {
    const isLatestPress = takeLatestPress();
    // Read at press time so a config push does not hand every link a new handler.
    const serverConfigs = appAtomRegistry.get(environmentServerConfigsAtom);
    const configLoaded = (environmentId: EnvironmentId) => serverConfigs.has(environmentId);
    let destination = nativePullRequestDestination(url, context, projects, configLoaded);
    if (!destination) {
      // A `#12` reference that names a pull request opens it; anything else leaves for the browser.
      const candidate = pullRequestCandidateForReferenceLink(url, context, projects, configLoaded);
      if (!candidate) return tryOpenWebLink(url, "pull-request");
      const preview = await readPreview({
        environmentId: EnvironmentId.make(candidate.environmentId),
        input: {
          projectId: ProjectId.make(candidate.projectId),
          ...(candidate.host === undefined ? {} : { host: candidate.host }),
          repository: candidate.repository,
          number: candidate.number,
        },
      });
      if (!isLatestPress()) return true;
      if (preview._tag !== "Success") return tryOpenWebLink(url, "pull-request");
      destination = candidate;
    }
    const params = withKnownPullRequestSummary({
      ...destination,
      ...(destination.navigationUrl ? { navigationId: nextLinkNavigationId() } : {}),
    });
    if (replace) navigation.dispatch(StackActions.replace("PullRequest", params));
    else navigation.dispatch(StackActions.push("PullRequest", params));
    return true;
  };
}

export function useOpenPullRequest(options?: {
  readonly replace?: boolean;
  readonly context?: PullRequestContext;
}) {
  const route = useRoute();
  const routeContext = route.params as
    | {
        environmentId?: string | string[];
        projectId?: string | string[];
        threadId?: string | string[];
      }
    | undefined;
  const first = (value: string | string[] | undefined) => {
    const text = Array.isArray(value) ? value[0] : value;
    return text?.trim() ? text : undefined;
  };
  const environmentId = options?.context?.environmentId ?? first(routeContext?.environmentId);
  const threadId = first(routeContext?.threadId);
  const thread = useThreadShell(
    environmentId && threadId
      ? { environmentId: EnvironmentId.make(environmentId), threadId: ThreadId.make(threadId) }
      : null,
  );
  const projectId =
    options?.context?.projectId ?? first(routeContext?.projectId) ?? thread?.projectId;
  const navigateToPullRequest = useNavigateToPullRequest({ replace: options?.replace });
  return (url: string) =>
    navigateToPullRequest(
      url,
      environmentId && projectId
        ? { environmentId: String(environmentId), projectId: String(projectId) }
        : null,
    );
}
