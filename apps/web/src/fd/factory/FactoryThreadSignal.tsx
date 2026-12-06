import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { ReactNode } from "react";

import { FactoryStatusBadge } from "./FactoryStatusBadge";
import { useFactoryThreadStatus } from "./hooks";

/**
 * A thread's Factory marker: its delivery's status word while the delivery is the owner's move,
 * else `children`, the thread's own state.
 */
export function FactoryThreadSignal({
  environmentId,
  threadId,
  children,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly children?: ReactNode;
}) {
  const word = useFactoryThreadStatus(environmentId, threadId);
  return word === null ? children : <FactoryStatusBadge presentation={{ word, tone: "yours" }} />;
}
