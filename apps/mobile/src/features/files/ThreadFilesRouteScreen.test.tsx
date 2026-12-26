/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const { harness, stub } = vi.hoisted(() => ({
  harness: {
    appBars: [] as Array<{ menus?: Array<{ items: Array<{ id: string }> }> }>,
    emptyStates: [] as Array<{ title: string; actionLabel?: string; onAction?: () => void }>,
    readError: null as string | null,
    readRefreshes: 0,
    mediaSources: [] as Array<{ name: string; mimeType: string } | undefined>,
  },
  stub: () => null,
}));

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("react-native-svg", () => ({
  default: stub,
  Defs: stub,
  LinearGradient: stub,
  Rect: stub,
  Stop: stub,
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock("../threads/thread-inspector-navigation", () => ({ fileReturnToThread: () => ({}) }));
vi.mock("./nativeSourceFileAdapter", () => ({ buildNativeSourceCommentData: () => null }));
vi.mock("./source-file-document", () => ({ prepareSourceFileDocument: () => ({ lines: [] }) }));
vi.mock("@react-navigation/native", () => ({
  StackActions: { replace: () => ({}), push: () => ({}) },
  useNavigation: () => ({ canGoBack: () => true, goBack: () => {}, dispatch: () => {} }),
  usePreventRemove: () => {},
}));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => ({ _tag: "Initial" }) }));
vi.mock("@t3tools/client-runtime/state/filesystem", () => ({
  resolveFilesystemReadAccess: () => ({ canReadFiles: true, isPending: false, error: null }),
}));
vi.mock("../../state/session", () => ({
  environmentSession: { sessionStateAtom: () => "session" },
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (atom: unknown) =>
    atom === "metadata"
      ? { data: { kind: "file" }, error: null, isSuccess: true, failure: null }
      : {
          data: null,
          error: harness.readError,
          isSuccess: false,
          failure: null,
          refresh: async () => {
            harness.readRefreshes += 1;
          },
        },
}));
vi.mock("../../state/presentation", () => ({
  useEnvironmentConnection: () => ({ isReady: true, connection: null }),
}));
vi.mock("../../state/projects", () => ({
  projectEnvironment: { fileMetadata: () => "metadata", readFile: () => "read" },
}));
vi.mock("../../state/use-thread-selection", () => ({
  useThreadSelection: () => ({
    selectedThread: { environmentId: "env" },
    selectedThreadProject: { title: "App", workspaceRoot: "/repo" },
  }),
}));
vi.mock("../../fd/multirepo", () => ({
  RepositorySelector: stub,
  useRepositoryFileWorkspace: (
    params: { environmentId: string; threadId: string },
    path: string,
  ) => ({
    cwd: "/repo",
    environmentId: params.environmentId,
    threadId: params.threadId,
    selectedThread: { environmentId: params.environmentId },
    projectId: "project",
    projectName: "App",
    repositoryTarget: undefined,
    repositoryId: undefined,
    repositoryWorkspace: null,
    relativePath: path,
  }),
}));
vi.mock("../../state/use-selected-thread-worktree", () => ({
  useSelectedThreadWorktree: () => ({ selectedThreadCwd: "/repo" }),
}));
vi.mock("../../state/assets", () => ({
  useFreshAssetUrl: () => ({ _tag: "Initial" }),
  useUnloadedAssetUrl: (url: string | null) => ({ url, setLoaded: () => {} }),
}));
vi.mock("../../state/mediaActions", () => ({
  useMediaActions: (source: (typeof harness.mediaSources)[number]) => {
    harness.mediaSources.push(source);
    return { actions: source ? [{ id: "save", title: "Save or share", run: () => {} }] : [] };
  },
}));
vi.mock("../layout/AdaptiveWorkspaceLayout", () => ({
  Inspector: stub,
  useAdaptiveWorkspaceLayout: () => ({ toggleAuxiliaryPane: () => {} }),
  useWorkspacePaneState: () => ({
    fileInspector: { supported: false },
    panes: { auxiliaryPaneVisible: false },
  }),
}));
vi.mock("../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({
    appearance: { codeWordBreak: false },
    setCodeWordBreak: () => {},
    themeAppearance: "dark",
  }),
}));
vi.mock("../threads/ThreadRouteScreen", () => ({ ThreadRouteScreen: stub }));
vi.mock("../review/ReviewSheet", () => ({ ReviewSelectionActionBar: stub }));
vi.mock("../review/useReviewCommentSelectionController", () => ({
  useReviewCommentSelectionController: () => ({ selectedRowIds: [], selectionAction: null }),
}));
vi.mock("./workspaceFileAssetUrl", () => ({
  useWorkspaceFileAssetUrlState: (input: { relativePath: string | null }) =>
    input.relativePath === null
      ? { _tag: "Initial", resource: null, refresh: async () => null }
      : {
          _tag: "Success",
          url: `https://env.test/api/assets/token/${encodeURIComponent(input.relativePath)}`,
          resource: { _tag: "media-file", threadId: "thread", path: input.relativePath },
          refresh: async () => null,
        },
}));
vi.mock("./useFullFileText", () => ({
  MOBILE_FULL_FILE_MAX_BYTES: 1,
  useFullFileText: () => null,
}));
vi.mock("./useFileTreeEntries", () => ({ useFileTreeEntries: () => ({ refresh: () => {} }) }));
vi.mock("../../components/ui/AppBar", () => ({
  AppBar: (props: (typeof harness.appBars)[number]) => {
    harness.appBars.push(props);
    return null;
  },
}));
vi.mock("../../components/ui/useBarInset", () => ({
  useContentTopInset: () => 0,
  useUnadjustedBottomInset: () => 0,
}));
vi.mock("../../components/ui/Toast", () => ({ Toast: stub }));
vi.mock("../../components/ui/EmptyState", () => ({
  EmptyState: (props: (typeof harness.emptyStates)[number]) => {
    harness.emptyStates.push(props);
    return null;
  },
}));
vi.mock("../../components/ui/FilePreviewModal", () => ({ FilePreviewModal: stub }));
vi.mock("../../components/LoadingScreen", () => ({ LoadingScreen: stub }));
vi.mock("../../lib/attachmentDocument", () => ({
  attachmentTextAtom: () => null,
  noAttachmentText: null,
}));
vi.mock("../../lib/copyTextWithHaptic", () => ({ copyTextWithHaptic: () => {} }));
vi.mock("./DelimitedFilePreview", () => ({ DelimitedFilePreview: stub }));
vi.mock("./AudioFilePreview", () => ({ AudioFilePreview: stub }));
vi.mock("./EpubFilePreview", () => ({ EpubFilePreview: stub }));
vi.mock("./FilePreviewFeedback", () => ({ FilePreviewLoading: stub, FilePreviewNotice: stub }));
vi.mock("./FileMarkdownPreview", () => ({ FileMarkdownPreview: stub }));
vi.mock("./FileTreeBrowser", () => ({ FileTreeBrowser: stub }));
vi.mock("./preload-workspace-file", () => ({ preloadWorkspaceFileContents: () => {} }));
vi.mock("./SourceFileSurface", () => ({ SourceFileSurface: stub }));
vi.mock("./WorkspaceFileImagePreview", () => ({ WorkspaceFileImagePreview: stub }));
vi.mock("./WorkspaceFilePreviewError", () => ({ WorkspaceFilePreviewError: stub }));
vi.mock("./WorkspaceFileVideoPreview", () => ({ WorkspaceFileVideoPreview: stub }));
vi.mock("./WorkspaceFileWebPreview", () => ({ WorkspaceFileWebPreview: stub }));

import { ThreadFileScreen } from "./ThreadFilesRouteScreen";

function renderFileScreen(path: readonly string[]) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    const route = { params: { environmentId: "env", threadId: "thread", path: [...path] } };
    const props = { route } as unknown as Parameters<typeof ThreadFileScreen>[0];
    act(() => root.render(<ThreadFileScreen {...props} />));
  } finally {
    act(() => root.unmount());
    container.remove();
  }
}

function fileMenuIds(path: readonly string[]) {
  harness.appBars.length = 0;
  renderFileScreen(path);
  return harness.appBars.at(-1)?.menus?.[0]?.items.map((item) => item.id) ?? [];
}

it("offers Open PDF for a workspace PDF with # in its name", () => {
  expect(fileMenuIds(["docs", "Invoice #42.pdf"])).toContain("open-pdf");
});

it("offers Try again on a workspace file that failed to read, reading it again", () => {
  harness.emptyStates.length = 0;
  harness.readError = "Environment disconnected";
  harness.readRefreshes = 0;
  try {
    renderFileScreen(["src", "main.ts"]);
  } finally {
    harness.readError = null;
  }
  const unavailable = harness.emptyStates.findLast((state) => state.title === "File unavailable");
  expect(unavailable?.actionLabel).toBe("Try again");
  unavailable?.onAction?.();
  expect(harness.readRefreshes).toBe(1);
});

it("gives an audio file the save and share actions in place of Copy path", () => {
  harness.mediaSources.length = 0;
  const ids = fileMenuIds(["sounds", "chime.mp3"]);
  expect(harness.mediaSources.at(-1)).toMatchObject({ name: "chime.mp3", mimeType: "audio/mpeg" });
  expect(ids).toContain("save");
  expect(ids).not.toContain("copy-path");
});

it("keeps Copy path and no media source for a text file", () => {
  harness.mediaSources.length = 0;
  const ids = fileMenuIds(["README.md"]);
  expect(harness.mediaSources.at(-1)).toBeUndefined();
  expect(ids).toContain("copy-path");
  expect(ids).not.toContain("save");
});
