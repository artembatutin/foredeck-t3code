import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";

import {
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  AuthSourceControlWriteScope,
  EnvironmentAuthorizationError,
} from "../../auth.ts";
import {
  CodeQualityAnnotations,
  CodeQualityAnnotationsInput,
  CodeQualityConnection,
  CodeQualityConnectionSaveInput,
  CodeQualityConnectionState,
  CodeQualityConnectionTestInput,
  CodeQualityConnectionTestResult,
  CodeQualityError,
  CodeQualityIssueDescribeInput,
  CodeQualityIssueDescription,
  CodeQualityProjectInput,
  CodeQualityTriageInput,
  CodeQualityTriageResult,
} from "./schemas.ts";

/**
 * The code quality WebSocket methods. Core `rpc.ts` spreads these into `WS_METHODS` and
 * `CodeQualityRpcs` into the RPC group; the scope and instrumentation tables below are spread
 * into their core maps the same way, so each core edit stays one line.
 */
export const CODE_QUALITY_WS_METHODS = {
  codeQualityConnectionGet: "codeQuality.connection.get",
  codeQualityConnectionSave: "codeQuality.connection.save",
  codeQualityConnectionRemove: "codeQuality.connection.remove",
  codeQualityConnectionTest: "codeQuality.connection.test",
  codeQualityAnnotations: "codeQuality.annotations",
  codeQualityIssuesTriage: "codeQuality.issues.triage",
  codeQualityIssuesDescribe: "codeQuality.issues.describe",
} as const;

const CodeQualityRpcError = Schema.Union([CodeQualityError, EnvironmentAuthorizationError]);

export const CodeQualityRpcs = [
  Rpc.make(CODE_QUALITY_WS_METHODS.codeQualityConnectionGet, {
    payload: CodeQualityProjectInput,
    success: CodeQualityConnectionState,
    error: CodeQualityRpcError,
  }),
  Rpc.make(CODE_QUALITY_WS_METHODS.codeQualityConnectionSave, {
    payload: CodeQualityConnectionSaveInput,
    success: CodeQualityConnection,
    error: CodeQualityRpcError,
  }),
  Rpc.make(CODE_QUALITY_WS_METHODS.codeQualityConnectionRemove, {
    payload: CodeQualityProjectInput,
    success: Schema.Void,
    error: CodeQualityRpcError,
  }),
  Rpc.make(CODE_QUALITY_WS_METHODS.codeQualityConnectionTest, {
    payload: CodeQualityConnectionTestInput,
    success: CodeQualityConnectionTestResult,
    error: CodeQualityRpcError,
  }),
  Rpc.make(CODE_QUALITY_WS_METHODS.codeQualityAnnotations, {
    payload: CodeQualityAnnotationsInput,
    success: CodeQualityAnnotations,
    error: CodeQualityRpcError,
  }),
  Rpc.make(CODE_QUALITY_WS_METHODS.codeQualityIssuesTriage, {
    payload: CodeQualityTriageInput,
    success: CodeQualityTriageResult,
    error: CodeQualityRpcError,
  }),
  Rpc.make(CODE_QUALITY_WS_METHODS.codeQualityIssuesDescribe, {
    payload: CodeQualityIssueDescribeInput,
    success: CodeQualityIssueDescription,
    error: CodeQualityRpcError,
  }),
] as const;

/** Reads, authorized server-side only; the client never guards them. */
export const CODE_QUALITY_RPC_READ_SCOPES = {
  [CODE_QUALITY_WS_METHODS.codeQualityConnectionGet]: AuthOrchestrationReadScope,
  [CODE_QUALITY_WS_METHODS.codeQualityAnnotations]: AuthOrchestrationReadScope,
  [CODE_QUALITY_WS_METHODS.codeQualityIssuesDescribe]: AuthOrchestrationReadScope,
} as const;

/** Writes, guarded on the client through `permissionAtom` and again on the server. */
export const CODE_QUALITY_CLIENT_GUARDED_RPC_SCOPES = {
  [CODE_QUALITY_WS_METHODS.codeQualityConnectionSave]: AuthSettingsWriteScope,
  [CODE_QUALITY_WS_METHODS.codeQualityConnectionRemove]: AuthSettingsWriteScope,
  // A test sends the token it is given to the server it is given.
  [CODE_QUALITY_WS_METHODS.codeQualityConnectionTest]: AuthSettingsWriteScope,
  // Changes an issue's status on SonarQube for everyone, like resolving a review thread.
  [CODE_QUALITY_WS_METHODS.codeQualityIssuesTriage]: AuthSourceControlWriteScope,
} as const;

/** Every code quality method under one instrumentation class. */
export const CODE_QUALITY_RPC_INSTRUMENTATION = Object.fromEntries(
  Object.values(CODE_QUALITY_WS_METHODS).map((method) => [method, "codeQuality"] as const),
) as {
  readonly [
    Method in (typeof CODE_QUALITY_WS_METHODS)[keyof typeof CODE_QUALITY_WS_METHODS]
  ]: "codeQuality";
};
