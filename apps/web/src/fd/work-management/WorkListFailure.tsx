import { T, Var } from "gt-react";

import { FdFailure } from "../states";

/** The Work list's failed read: which sources could not be read, and Retry to read them again. */
export function WorkListFailure({
  sources,
  retrying,
  onRetry,
}: {
  sources: ReadonlyArray<string>;
  retrying: boolean;
  onRetry: () => void;
}) {
  return (
    <FdFailure
      message={
        <T>
          Could not read <Var>{sources.join(", ")}</Var>.
        </T>
      }
      retrying={retrying}
      onRetry={onRetry}
    />
  );
}
