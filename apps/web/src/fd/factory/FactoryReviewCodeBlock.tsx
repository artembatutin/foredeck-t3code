import {
  decodeFactoryReviewBlock,
  factoryFindingSeverity,
  factoryFindingsInOrder,
} from "@t3tools/client-runtime/fd/factory";
import type { FactoryAcceptanceStatus, FactoryReview } from "@t3tools/contracts/fd/factory";
import { useGT } from "gt-react";
import { BracesIcon, ListChecksIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { MarkdownCodeBlock } from "../../components/chat/MarkdownCodeBlock";
import { Button } from "../../components/ui/button";
import {
  NotVerifiedList,
  ReviewBadge,
  type ReviewTone,
  ReviewRow,
  SeverityBadge,
} from "../review-findings";

type RenderFilePath = (path: string, line: number | null) => ReactNode;

const STATUS_TONES = {
  verified: "success",
  failed: "blocking",
  untested: "warning",
} as const satisfies Record<FactoryAcceptanceStatus, ReviewTone>;

/**
 * A closed ```json block: a Factory review renders as a card with a JSON toggle back to
 * `children` (the highlighted code); anything else renders as `fallback`.
 */
export function FactoryReviewCodeBlock({
  code,
  fenceTitle,
  theme,
  renderFilePath,
  fallback,
  children,
}: {
  code: string;
  fenceTitle: string | null;
  theme: "light" | "dark";
  renderFilePath: RenderFilePath;
  fallback: ReactNode;
  children: ReactNode;
}) {
  const gt = useGT();
  const review = decodeFactoryReviewBlock(code);
  const [showJson, setShowJson] = useState(false);
  if (!review) return fallback;
  const toggleLabel = showJson ? gt`Show review` : gt`Show JSON`;
  return (
    <MarkdownCodeBlock
      code={code}
      language="json"
      fenceTitle={fenceTitle}
      theme={theme}
      isStreaming={false}
      canWrap={showJson}
      viewToggle={
        <Button
          type="button"
          variant={showJson ? "secondary" : "ghost-muted"}
          size="xs"
          aria-pressed={showJson}
          aria-label={toggleLabel}
          onClick={() => setShowJson((value) => !value)}
        >
          {showJson ? <ListChecksIcon /> : <BracesIcon />}
          JSON
        </Button>
      }
    >
      {showJson ? children : <ReviewCard review={review} renderFilePath={renderFilePath} />}
    </MarkdownCodeBlock>
  );
}

function ReviewCard({
  review,
  renderFilePath,
}: {
  review: FactoryReview;
  renderFilePath: RenderFilePath;
}) {
  const gt = useGT();
  const [toggled, setToggled] = useState<ReadonlySet<string>>(() => new Set());
  const toggle = (key: string) =>
    setToggled((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const statusLabels: Record<FactoryAcceptanceStatus, string> = {
    verified: gt`Verified`,
    failed: gt({ context: "acceptance status" })`Failed`,
    untested: gt`Untested`,
  };
  return (
    <div className="flex flex-col gap-3 px-3 pt-2 pb-3 text-sm">
      <div className="flex items-center gap-2">
        <span className="font-medium">{gt`Factory review`}</span>
        {review.verdict === "pass" ? (
          <ReviewBadge tone="success" label={gt({ context: "review verdict" })`Pass`} />
        ) : (
          <ReviewBadge tone="blocking" label={gt`Changes required`} />
        )}
      </div>
      {review.findings.length > 0 ? (
        <ol aria-label={gt`Findings`}>
          {factoryFindingsInOrder(review.findings).map((finding) => {
            const key = `finding:${finding.id}`;
            return (
              <ReviewRow
                key={key}
                badge={<SeverityBadge severity={factoryFindingSeverity(finding)} />}
                location={renderFilePath(finding.file, finding.line)}
                text={finding.detail}
                expanded={toggled.has(key)}
                onPress={() => toggle(key)}
              />
            );
          })}
        </ol>
      ) : null}
      {review.acceptance.length > 0 ? (
        <section className="flex flex-col gap-1">
          <h4 className="text-xs font-medium text-muted-foreground">{gt`Acceptance`}</h4>
          <ol aria-label={gt`Acceptance`}>
            {review.acceptance.map((entry) => {
              const key = `criterion:${entry.criterion}`;
              // A criterion that did not pass starts open; choosing it flips that.
              const expanded = toggled.has(key) !== (entry.status !== "verified");
              return (
                <ReviewRow
                  key={key}
                  badge={
                    <ReviewBadge
                      tone={STATUS_TONES[entry.status]}
                      label={statusLabels[entry.status]}
                    />
                  }
                  location={`${entry.criterion}.`}
                  text={entry.requirement ?? entry.evidence}
                  expanded={expanded}
                  onPress={() => toggle(key)}
                >
                  {entry.requirement === undefined ? null : (
                    <p className="whitespace-pre-wrap break-words">{entry.evidence}</p>
                  )}
                  {entry.paths.length > 0 ? (
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      {entry.paths.map((path) => (
                        <span key={path}>{renderFilePath(path, null)}</span>
                      ))}
                    </div>
                  ) : null}
                </ReviewRow>
              );
            })}
          </ol>
        </section>
      ) : null}
      <NotVerifiedList items={review.missing_evidence} />
    </div>
  );
}
