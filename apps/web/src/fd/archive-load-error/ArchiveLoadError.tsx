import { T } from "gt-react";

import { Button } from "../../components/ui/button";
import { FdInlineError } from "../states";

/** Says an environment's archive did not load, above threads that did, with Try again. */
export function ArchiveLoadError({
  message,
  onRetry,
  retrying,
}: {
  message: string;
  onRetry: () => void;
  retrying: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <FdInlineError>
        <T>Could not load every archive</T>
        {" · "}
        {message}
      </FdInlineError>
      <ArchiveRetryButton onRetry={onRetry} retrying={retrying} />
    </div>
  );
}

export function ArchiveRetryButton({
  onRetry,
  retrying,
}: {
  onRetry: () => void;
  retrying: boolean;
}) {
  return (
    <Button type="button" size="xs" variant="outline" disabled={retrying} onClick={onRetry}>
      <T>Try again</T>
    </Button>
  );
}
