/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { mSource } from "gt-react-native";
import type { DraftComposerImageAttachment } from "../lib/composerImages";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  insertContext: vi.fn((_key: string, _context: unknown) => true),
  appendAttachments: vi.fn(
    (_key: string, _attachments: ReadonlyArray<unknown>, _options: unknown) => 0,
  ),
  alert: vi.fn(),
  setPendingConnectionError: vi.fn(),
}));

vi.mock("expo-crypto", () => ({ randomUUID: () => "uuid" }));
vi.mock("react-native", () => ({ Alert: { alert: vi.fn() } }));
vi.mock("react", () => ({}));
vi.mock("gt-react-native", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react-native")>();
  return { ...gt, useLocale: () => "en", useMessages: () => gt.mSource };
});
vi.mock("@effect/atom-react", () => ({}));
vi.mock("../lib/clock", () => ({}));
vi.mock("../lib/uuid", () => ({ uuidv4: () => "uuid" }));
vi.mock("../lib/commandMetadata", () => ({}));
vi.mock("./queued-run-edit", () => ({}));
vi.mock("./use-thread-selection", () => ({}));
vi.mock("./use-thread-detail", () => ({}));
vi.mock("./use-atom-command", () => ({}));
vi.mock("./session", () => ({ readEnvironmentScope: () => true }));
vi.mock("./orchestration", () => ({ orchestrationEnvironment: {} }));
vi.mock("./preferences", () => ({ mobilePreferencesAtom: {} }));
vi.mock("./entities", () => ({ useServerConfigs: () => new Map() }));
vi.mock("./threads", () => ({ environmentThreadDetails: {}, threadEnvironment: {} }));
vi.mock("./thread-outbox", () => ({ enqueueThreadOutboxMessage: vi.fn() }));
vi.mock("./use-thread-outbox", () => ({ dispatchingQueuedMessageIdsAtom: {} }));
vi.mock("./composer-attachment-uploads", () => ({}));
vi.mock("../lib/attachmentUpload", () => ({}));
vi.mock("../lib/composerImages", () => ({}));
vi.mock("../lib/composerAttachmentPreviewRetention", () => ({}));
vi.mock("../lib/copyTextWithHaptic", () => ({}));
vi.mock("../components/ui/Dialog", () => ({ alert: state.alert }));
vi.mock("./use-composer-drafts", () => ({
  insertComposerDraftContext: state.insertContext,
  appendComposerDraftAttachments: state.appendAttachments,
}));
vi.mock("./use-remote-environment-registry", () => ({
  setPendingConnectionError: state.setPendingConnectionError,
}));

import { appendReviewCommentToDraft } from "./use-thread-composer-state";

const image = (id: string) => ({ id }) as unknown as DraftComposerImageAttachment;

const appendComment = () =>
  appendReviewCommentToDraft(
    {
      environmentId: EnvironmentId.make("primary"),
      threadId: ThreadId.make("thread"),
      draft: { text: "Look at this", records: [] },
      attachments: [image("a"), image("b")],
    },
    mSource,
  );

beforeEach(() => {
  vi.clearAllMocks();
  state.insertContext.mockReturnValue(true);
  state.appendAttachments.mockReturnValue(0);
});

describe("appendReviewCommentToDraft", () => {
  it("alerts when the draft rejects the comment's images", () => {
    state.appendAttachments.mockReturnValue(2);

    appendComment();

    expect(state.insertContext).toHaveBeenCalledOnce();
    expect(state.appendAttachments).toHaveBeenCalledOnce();
    expect(state.alert).toHaveBeenCalledOnce();
    expect(state.alert).toHaveBeenCalledWith(
      "Some images were not added",
      expect.stringContaining("2 comment attachments were not added"),
    );
    expect(state.setPendingConnectionError).not.toHaveBeenCalled();
  });

  it("does not alert when every image fits", () => {
    appendComment();

    expect(state.appendAttachments).toHaveBeenCalledOnce();
    expect(state.alert).not.toHaveBeenCalled();
  });
});
