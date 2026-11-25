import { createAssistantCommands } from "@t3tools/client-runtime/fd/assistant";
import { connectionAtomRuntime } from "~/connection/runtime";

export const {
  readOverview,
  readArchivedThreads,
  controlAssignment,
  readSpeech,
  readReview,
  reviseReview,
  startReview,
} = createAssistantCommands(connectionAtomRuntime);
