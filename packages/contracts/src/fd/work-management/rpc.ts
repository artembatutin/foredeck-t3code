import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";

import {
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  AuthWorkReadScope,
  AuthWorkWriteScope,
  EnvironmentAuthorizationError,
} from "../../auth.ts";
import { NonNegativeInt } from "../../baseSchemas.ts";
import {
  WorkCommentDeleteInput,
  WorkCommentEditInput,
  WorkCommentInput,
  WorkCommentResult,
  WorkCommentsPage,
  WorkCommentsPageInput,
  WorkDeleteTimeLogInput,
  WorkUpdateTimeLogInput,
  WorkTimeTotals,
  WorkLogTimeInput,
  WorkLogTimeResult,
  WorkSetEstimateInput,
  WorkDismissResultInput,
  WorkRestoreResultInput,
  WorkError,
  WorkItemCreateInput,
  WorkItemDetail,
  WorkItemGetInput,
  WorkItemPatch,
  WorkItemSummary,
  WorkLinkSetInput,
  WorkLinkSetResult,
  WorkLinksQuery,
  WorkLinksResult,
  WorkListQuery,
  WorkListResult,
  WorkPeopleQuery,
  WorkPeopleResult,
  WorkRefreshInput,
  WorkSetStatusInput,
  WorkSource,
  WorkSourceList,
  WorkSourceRefInput,
  WorkSourceSaveInput,
  WorkSourcesListInput,
  WorkSourceTestInput,
  WorkSourceTestResult,
  WorkSourceWorkflow,
  WorkSourceWorkflowInput,
  WorkSourceVersions,
  WorkSourceVersionsInput,
  WorkSourceTypes,
  WorkSourceTypesInput,
  WorkVersion,
  WorkVersionCreateInput,
  WorkVersionProgress,
  WorkVersionProgressInput,
  WorkVersionUpdateInput,
  WorkOpenItems,
  WorkOpenItemsInput,
  WorkStartThreadInput,
  WorkStartThreadResult,
} from "./schemas.ts";
import {
  WorkProposal,
  WorkProposalCloseInput,
  WorkProposalCreateInput,
  WorkProposalGetInput,
  WorkProposalGetResult,
  WorkProposalSaveInput,
  WorkProposalWriteResult,
} from "./proposals.ts";

/**
 * The Work WebSocket methods. Core `rpc.ts` spreads these into `WS_METHODS` and `WorkRpcs`
 * into the RPC group; the scope and instrumentation tables below are spread into their core
 * maps the same way, so each core edit stays one line.
 */
export const WORK_WS_METHODS = {
  workSourcesList: "work.sources.list",
  workSourcesSave: "work.sources.save",
  workSourcesDisconnect: "work.sources.disconnect",
  workSourcesRestore: "work.sources.restore",
  workSourcesTest: "work.sources.test",
  workSourcesWorkflow: "work.sources.workflow",
  workSourcesVersions: "work.sources.versions",
  workSourcesTypes: "work.sources.types",
  workSourcesCreateVersion: "work.sources.createVersion",
  workSourcesUpdateVersion: "work.sources.updateVersion",
  workSourcesVersionProgress: "work.sources.versionProgress",
  workItemsList: "work.items.list",
  workItemsOpen: "work.items.open",
  workItemsGet: "work.items.get",
  workItemsPeople: "work.items.people",
  workItemsCreate: "work.items.create",
  workItemsUpdate: "work.items.update",
  workItemsSetStatus: "work.items.setStatus",
  workItemsComment: "work.items.comment",
  workItemsComments: "work.items.comments",
  workItemsEditComment: "work.items.editComment",
  workItemsDeleteComment: "work.items.deleteComment",
  workItemsLogTime: "work.items.logTime",
  workItemsDeleteTimeLog: "work.items.deleteTimeLog",
  workItemsUpdateTimeLog: "work.items.updateTimeLog",
  workItemsSetEstimate: "work.items.setEstimate",
  workItemsDismissResult: "work.items.dismissResult",
  workItemsRestoreResult: "work.items.restoreResult",
  workLinksList: "work.links.list",
  workLinksSet: "work.links.set",
  workRefresh: "work.refresh",
  workSubscribeRefreshes: "work.subscribeRefreshes",
  workThreadsStart: "work.threads.start",
  workProposalsGet: "work.proposals.get",
  workProposalsSave: "work.proposals.save",
  workProposalsCreate: "work.proposals.create",
  workProposalsClose: "work.proposals.close",
} as const;

const WorkRpcError = Schema.Union([WorkError, EnvironmentAuthorizationError]);

const WsWorkSourcesListRpc = Rpc.make(WORK_WS_METHODS.workSourcesList, {
  payload: WorkSourcesListInput,
  success: WorkSourceList,
  error: WorkRpcError,
});
const WsWorkSourcesSaveRpc = Rpc.make(WORK_WS_METHODS.workSourcesSave, {
  payload: WorkSourceSaveInput,
  success: WorkSource,
  error: WorkRpcError,
});
const WsWorkSourcesDisconnectRpc = Rpc.make(WORK_WS_METHODS.workSourcesDisconnect, {
  payload: WorkSourceRefInput,
  success: WorkSource,
  error: WorkRpcError,
});
const WsWorkSourcesRestoreRpc = Rpc.make(WORK_WS_METHODS.workSourcesRestore, {
  payload: WorkSourceRefInput,
  success: WorkSource,
  error: WorkRpcError,
});
const WsWorkSourcesTestRpc = Rpc.make(WORK_WS_METHODS.workSourcesTest, {
  payload: WorkSourceTestInput,
  success: WorkSourceTestResult,
  error: WorkRpcError,
});
const WsWorkSourcesWorkflowRpc = Rpc.make(WORK_WS_METHODS.workSourcesWorkflow, {
  payload: WorkSourceWorkflowInput,
  success: WorkSourceWorkflow,
  error: WorkRpcError,
});
const WsWorkSourcesVersionsRpc = Rpc.make(WORK_WS_METHODS.workSourcesVersions, {
  payload: WorkSourceVersionsInput,
  success: WorkSourceVersions,
  error: WorkRpcError,
});
const WsWorkSourcesTypesRpc = Rpc.make(WORK_WS_METHODS.workSourcesTypes, {
  payload: WorkSourceTypesInput,
  success: WorkSourceTypes,
  error: WorkRpcError,
});
const WsWorkSourcesCreateVersionRpc = Rpc.make(WORK_WS_METHODS.workSourcesCreateVersion, {
  payload: WorkVersionCreateInput,
  success: WorkVersion,
  error: WorkRpcError,
});
const WsWorkSourcesUpdateVersionRpc = Rpc.make(WORK_WS_METHODS.workSourcesUpdateVersion, {
  payload: WorkVersionUpdateInput,
  success: WorkVersion,
  error: WorkRpcError,
});
const WsWorkSourcesVersionProgressRpc = Rpc.make(WORK_WS_METHODS.workSourcesVersionProgress, {
  payload: WorkVersionProgressInput,
  success: WorkVersionProgress,
  error: WorkRpcError,
});
const WsWorkItemsOpenRpc = Rpc.make(WORK_WS_METHODS.workItemsOpen, {
  payload: WorkOpenItemsInput,
  success: WorkOpenItems,
  error: WorkRpcError,
});
const WsWorkItemsListRpc = Rpc.make(WORK_WS_METHODS.workItemsList, {
  payload: WorkListQuery,
  success: WorkListResult,
  error: WorkRpcError,
});
const WsWorkItemsGetRpc = Rpc.make(WORK_WS_METHODS.workItemsGet, {
  payload: WorkItemGetInput,
  success: WorkItemDetail,
  error: WorkRpcError,
});
const WsWorkItemsPeopleRpc = Rpc.make(WORK_WS_METHODS.workItemsPeople, {
  payload: WorkPeopleQuery,
  success: WorkPeopleResult,
  error: WorkRpcError,
});
const WsWorkItemsCreateRpc = Rpc.make(WORK_WS_METHODS.workItemsCreate, {
  payload: WorkItemCreateInput,
  success: WorkItemSummary,
  error: WorkRpcError,
});
const WsWorkItemsUpdateRpc = Rpc.make(WORK_WS_METHODS.workItemsUpdate, {
  payload: WorkItemPatch,
  success: WorkItemSummary,
  error: WorkRpcError,
});
const WsWorkItemsSetStatusRpc = Rpc.make(WORK_WS_METHODS.workItemsSetStatus, {
  payload: WorkSetStatusInput,
  success: WorkItemSummary,
  error: WorkRpcError,
});
const WsWorkItemsCommentRpc = Rpc.make(WORK_WS_METHODS.workItemsComment, {
  payload: WorkCommentInput,
  success: WorkCommentResult,
  error: WorkRpcError,
});
const WsWorkItemsCommentsRpc = Rpc.make(WORK_WS_METHODS.workItemsComments, {
  payload: WorkCommentsPageInput,
  success: WorkCommentsPage,
  error: WorkRpcError,
});
const WsWorkItemsEditCommentRpc = Rpc.make(WORK_WS_METHODS.workItemsEditComment, {
  payload: WorkCommentEditInput,
  success: Schema.Void,
  error: WorkRpcError,
});
const WsWorkItemsDeleteCommentRpc = Rpc.make(WORK_WS_METHODS.workItemsDeleteComment, {
  payload: WorkCommentDeleteInput,
  success: Schema.Void,
  error: WorkRpcError,
});
const WsWorkItemsLogTimeRpc = Rpc.make(WORK_WS_METHODS.workItemsLogTime, {
  payload: WorkLogTimeInput,
  success: WorkLogTimeResult,
  error: WorkRpcError,
});
const WsWorkItemsDeleteTimeLogRpc = Rpc.make(WORK_WS_METHODS.workItemsDeleteTimeLog, {
  payload: WorkDeleteTimeLogInput,
  success: Schema.Void,
  error: WorkRpcError,
});
const WsWorkItemsUpdateTimeLogRpc = Rpc.make(WORK_WS_METHODS.workItemsUpdateTimeLog, {
  payload: WorkUpdateTimeLogInput,
  success: WorkTimeTotals,
  error: WorkRpcError,
});
const WsWorkItemsSetEstimateRpc = Rpc.make(WORK_WS_METHODS.workItemsSetEstimate, {
  payload: WorkSetEstimateInput,
  success: WorkTimeTotals,
  error: WorkRpcError,
});
const WsWorkItemsDismissResultRpc = Rpc.make(WORK_WS_METHODS.workItemsDismissResult, {
  payload: WorkDismissResultInput,
  success: Schema.Void,
  error: WorkRpcError,
});
const WsWorkItemsRestoreResultRpc = Rpc.make(WORK_WS_METHODS.workItemsRestoreResult, {
  payload: WorkRestoreResultInput,
  success: Schema.Void,
  error: WorkRpcError,
});
const WsWorkLinksListRpc = Rpc.make(WORK_WS_METHODS.workLinksList, {
  payload: WorkLinksQuery,
  success: WorkLinksResult,
  error: WorkRpcError,
});
const WsWorkLinksSetRpc = Rpc.make(WORK_WS_METHODS.workLinksSet, {
  payload: WorkLinkSetInput,
  success: WorkLinkSetResult,
  error: WorkRpcError,
});
const WsWorkRefreshRpc = Rpc.make(WORK_WS_METHODS.workRefresh, {
  payload: WorkRefreshInput,
  success: Schema.Void,
  error: WorkRpcError,
});
/** An epoch that moves whenever Work data changed; clients refetch what they show. */
const WsWorkSubscribeRefreshesRpc = Rpc.make(WORK_WS_METHODS.workSubscribeRefreshes, {
  payload: Schema.Struct({}),
  success: NonNegativeInt,
  error: EnvironmentAuthorizationError,
  stream: true,
});
const WsWorkThreadsStartRpc = Rpc.make(WORK_WS_METHODS.workThreadsStart, {
  payload: WorkStartThreadInput,
  success: WorkStartThreadResult,
  error: WorkRpcError,
});

const WsWorkProposalsGetRpc = Rpc.make(WORK_WS_METHODS.workProposalsGet, {
  payload: WorkProposalGetInput,
  success: WorkProposalGetResult,
  error: WorkRpcError,
});
const WsWorkProposalsSaveRpc = Rpc.make(WORK_WS_METHODS.workProposalsSave, {
  payload: WorkProposalSaveInput,
  success: WorkProposalWriteResult,
  error: WorkRpcError,
});
const WsWorkProposalsCreateRpc = Rpc.make(WORK_WS_METHODS.workProposalsCreate, {
  payload: WorkProposalCreateInput,
  success: WorkProposalWriteResult,
  error: WorkRpcError,
});
const WsWorkProposalsCloseRpc = Rpc.make(WORK_WS_METHODS.workProposalsClose, {
  payload: WorkProposalCloseInput,
  success: WorkProposal,
  error: WorkRpcError,
});

export const WorkRpcs = [
  WsWorkSourcesListRpc,
  WsWorkSourcesSaveRpc,
  WsWorkSourcesDisconnectRpc,
  WsWorkSourcesRestoreRpc,
  WsWorkSourcesTestRpc,
  WsWorkSourcesWorkflowRpc,
  WsWorkSourcesVersionsRpc,
  WsWorkSourcesTypesRpc,
  WsWorkSourcesCreateVersionRpc,
  WsWorkSourcesUpdateVersionRpc,
  WsWorkSourcesVersionProgressRpc,
  WsWorkItemsListRpc,
  WsWorkItemsOpenRpc,
  WsWorkItemsGetRpc,
  WsWorkItemsPeopleRpc,
  WsWorkItemsCreateRpc,
  WsWorkItemsUpdateRpc,
  WsWorkItemsSetStatusRpc,
  WsWorkItemsCommentRpc,
  WsWorkItemsCommentsRpc,
  WsWorkItemsEditCommentRpc,
  WsWorkItemsDeleteCommentRpc,
  WsWorkItemsLogTimeRpc,
  WsWorkItemsDeleteTimeLogRpc,
  WsWorkItemsUpdateTimeLogRpc,
  WsWorkItemsSetEstimateRpc,
  WsWorkItemsDismissResultRpc,
  WsWorkItemsRestoreResultRpc,
  WsWorkLinksListRpc,
  WsWorkLinksSetRpc,
  WsWorkRefreshRpc,
  WsWorkSubscribeRefreshesRpc,
  WsWorkThreadsStartRpc,
  WsWorkProposalsGetRpc,
  WsWorkProposalsSaveRpc,
  WsWorkProposalsCreateRpc,
  WsWorkProposalsCloseRpc,
] as const;

/**
 * Reads and the refresh request, authorized server-side only; the client never guards them. A
 * read-only client asking to look again must not be told it may not look.
 */
export const WORK_RPC_READ_SCOPES = {
  [WORK_WS_METHODS.workSourcesList]: AuthWorkReadScope,
  [WORK_WS_METHODS.workSourcesWorkflow]: AuthWorkReadScope,
  [WORK_WS_METHODS.workSourcesVersions]: AuthWorkReadScope,
  [WORK_WS_METHODS.workSourcesTypes]: AuthWorkReadScope,
  [WORK_WS_METHODS.workSourcesVersionProgress]: AuthWorkReadScope,
  [WORK_WS_METHODS.workItemsList]: AuthWorkReadScope,
  [WORK_WS_METHODS.workItemsOpen]: AuthWorkReadScope,
  [WORK_WS_METHODS.workItemsGet]: AuthWorkReadScope,
  [WORK_WS_METHODS.workItemsComments]: AuthWorkReadScope,
  [WORK_WS_METHODS.workItemsPeople]: AuthWorkReadScope,
  [WORK_WS_METHODS.workLinksList]: AuthWorkReadScope,
  [WORK_WS_METHODS.workSubscribeRefreshes]: AuthWorkReadScope,
  [WORK_WS_METHODS.workRefresh]: AuthWorkReadScope,
  [WORK_WS_METHODS.workProposalsGet]: AuthWorkReadScope,
} as const;

/** Writes, guarded on the client through `permissionAtom` and again on the server. */
export const WORK_CLIENT_GUARDED_RPC_SCOPES = {
  [WORK_WS_METHODS.workSourcesSave]: AuthSettingsWriteScope,
  [WORK_WS_METHODS.workSourcesDisconnect]: AuthSettingsWriteScope,
  [WORK_WS_METHODS.workSourcesRestore]: AuthSettingsWriteScope,
  [WORK_WS_METHODS.workSourcesTest]: AuthSettingsWriteScope,
  [WORK_WS_METHODS.workSourcesCreateVersion]: AuthWorkWriteScope,
  [WORK_WS_METHODS.workSourcesUpdateVersion]: AuthWorkWriteScope,
  [WORK_WS_METHODS.workItemsCreate]: AuthWorkWriteScope,
  [WORK_WS_METHODS.workItemsUpdate]: AuthWorkWriteScope,
  [WORK_WS_METHODS.workItemsSetStatus]: AuthWorkWriteScope,
  [WORK_WS_METHODS.workItemsComment]: AuthWorkWriteScope,
  [WORK_WS_METHODS.workItemsEditComment]: AuthWorkWriteScope,
  [WORK_WS_METHODS.workItemsDeleteComment]: AuthWorkWriteScope,
  [WORK_WS_METHODS.workItemsLogTime]: AuthWorkWriteScope,
  [WORK_WS_METHODS.workItemsDeleteTimeLog]: AuthWorkWriteScope,
  [WORK_WS_METHODS.workItemsUpdateTimeLog]: AuthWorkWriteScope,
  [WORK_WS_METHODS.workItemsSetEstimate]: AuthWorkWriteScope,
  [WORK_WS_METHODS.workItemsDismissResult]: AuthWorkWriteScope,
  [WORK_WS_METHODS.workItemsRestoreResult]: AuthWorkWriteScope,
  [WORK_WS_METHODS.workLinksSet]: AuthWorkWriteScope,
  [WORK_WS_METHODS.workThreadsStart]: AuthOrchestrationOperateScope,
  [WORK_WS_METHODS.workProposalsSave]: AuthWorkWriteScope,
  [WORK_WS_METHODS.workProposalsCreate]: AuthWorkWriteScope,
  [WORK_WS_METHODS.workProposalsClose]: AuthWorkWriteScope,
} as const;

/** Every Work method under one instrumentation class. */
export const WORK_RPC_INSTRUMENTATION = Object.fromEntries(
  Object.values(WORK_WS_METHODS).map((method) => [method, "work"] as const),
) as { readonly [Method in (typeof WORK_WS_METHODS)[keyof typeof WORK_WS_METHODS]]: "work" };
