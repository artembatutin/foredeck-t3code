import type { EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useState } from "react";

import ChatMarkdown from "../../components/ChatMarkdown";
import { useTallEnoughToFold } from "../../components/chat/useTallEnoughToFold";
import { Button } from "../../components/ui/button";

export function WorkMarkdown({
  text,
  environmentId,
  fold = false,
}: {
  text: string;
  environmentId: EnvironmentId;
  fold?: boolean;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const { ref, tallEnough } = useTallEnoughToFold(fold);
  const folded = tallEnough && !expanded;
  return (
    <div className="flex flex-col items-start">
      <div className={folded ? "max-h-44 w-full overflow-hidden" : "w-full"}>
        <div ref={ref}>
          <ChatMarkdown
            text={text}
            cwd={undefined}
            environmentId={environmentId}
            isStreaming={false}
            lineBreaks
            headingLevelOffset={3}
          />
        </div>
      </div>
      {tallEnough ? (
        <Button
          size="xs"
          variant="ghost-muted"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? gt`Show less` : gt`Show more`}
        </Button>
      ) : null}
    </div>
  );
}
