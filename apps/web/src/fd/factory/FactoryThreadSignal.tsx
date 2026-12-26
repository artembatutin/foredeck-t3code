import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ReactNode } from "react";

import { FactoryStatusBadge } from "./FactoryStatusBadge";
import { useFactoryThreadStatus } from "./hooks";

/**
 * A thread's Factory marker: its delivery's status word while the delivery is the owner's move, or
 * its stage on its running author's thread, else `children`, the thread's own state.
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
  const presentation = useFactoryThreadStatus(environmentId, threadId);
  return presentation === null ? children : <FactoryStatusBadge presentation={presentation} />;
}
