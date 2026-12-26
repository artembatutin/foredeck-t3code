import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { T } from "gt-react";
import { type ReactNode, useState } from "react";

import { Button } from "../../components/ui/button";
import { cn } from "../../lib/utils";
import { useAtomCommand } from "../../state/use-atom-command";
import { factoryErrorText } from "./deliver";
import { factoryEnvironment } from "./state";
import { FdInlineError } from "../states";

/**
 * A main check sentence with Check main now after it, which starts the project's saved main check,
 * and the line saying why it could not. Disabled while a check runs, without a saved main check
 * command, and for a session that may not run one.
 */
export function CheckMainNow({
  environmentId,
  projectId,
  running,
  noCommand,
  className,
  children,
  after,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  running: boolean;
  noCommand: boolean;
  className?: string;
  children: ReactNode;
  /** A control after Check main now, on the same line. */
  after?: ReactNode;
}) {
  const run = useAtomCommand(factoryEnvironment.runMainCheck);
  const permitted = useAtomValue(factoryEnvironment.runMainCheck.permissionAtom(environmentId));
  const [error, setError] = useState<string | null>(null);
  const check = async () => {
    setError(null);
    const result = await run({ environmentId, input: { projectId } });
    if (result._tag === "Failure") setError(factoryErrorText(result.cause));
  };
  return (
    <div className={cn("space-y-1", className)}>
      <div className="flex items-center gap-2">
        {children}
        <Button
          size="xs"
          variant="outline"
          disabled={noCommand || !permitted || running}
          onClick={() => void check()}
        >
          {running ? <T>Checking main…</T> : <T>Check main now</T>}
        </Button>
        {after}
      </div>
      {error !== null ? <FdInlineError>{error}</FdInlineError> : null}
    </div>
  );
}
