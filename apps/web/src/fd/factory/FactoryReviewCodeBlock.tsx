import { decodeFactoryReviewBlock } from "@t3tools/client-runtime/fd/factory";
import type {
  FactoryAcceptanceStatus,
  FactoryFindingSeverity,
  FactoryReview,
} from "@t3tools/contracts/fd/factory";
import { useGT } from "gt-react";
import { BracesIcon, ListChecksIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { MarkdownCodeBlock } from "../../components/chat/MarkdownCodeBlock";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";

type RenderFilePath = (path: string, line: number | null) => ReactNode;

const SEVERITIES: ReadonlyArray<FactoryFindingSeverity> = ["high", "medium", "low"];
const STATUS_VARIANTS = {
  verified: "success",
  failed: "error",
  untested: "warning",
} as const satisfies Record<FactoryAcceptanceStatus, string>;
const CLAMP_CHARACTERS = 280;
const CLAMP_LINES = 3;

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
  const severityHeading = (severity: FactoryFindingSeverity, count: number) => {
    switch (severity) {
      case "high":
        return gt`High severity (${{ count }})`;
      case "medium":
        return gt`Medium severity (${{ count }})`;
      case "low":
        return gt`Low severity (${{ count }})`;
    }
  };
  const statusLabels: Record<FactoryAcceptanceStatus, string> = {
    verified: gt`Verified`,
    failed: gt({ context: "acceptance status" })`Failed`,
    untested: gt`Untested`,
  };
  return (
    <div className="flex flex-col gap-4 px-3 pt-2 pb-3 text-sm">
      <div className="flex items-center gap-2">
        <span className="font-medium">{gt`Factory review`}</span>
        {review.verdict === "pass" ? (
          <Badge variant="success">{gt({ context: "review verdict" })`Pass`}</Badge>
        ) : (
          <Badge variant="error">{gt`Changes required`}</Badge>
        )}
      </div>
      {SEVERITIES.map((severity) => {
        const findings = review.findings.filter((finding) => finding.severity === severity);
        if (findings.length === 0) return null;
        return (
          <section key={severity} className="flex flex-col gap-2">
            <h4 className="text-xs font-medium text-muted-foreground">
              {severityHeading(severity, findings.length)}
            </h4>
            <ul className="flex flex-col gap-2">
              {findings.map((finding) => (
                <li key={finding.id} className="flex flex-col gap-1">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <Badge size="sm" variant={finding.required ? "warning" : "outline"}>
                      {finding.required ? gt`Required` : gt`Optional`}
                    </Badge>
                    {renderFilePath(finding.file, finding.line)}
                  </div>
                  <ClampedText text={finding.detail} />
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      {review.acceptance.length > 0 ? (
        <section className="flex flex-col gap-2">
          <h4 className="text-xs font-medium text-muted-foreground">{gt`Acceptance`}</h4>
          <ul className="flex flex-col gap-2">
            {review.acceptance.map((entry) => (
              <li key={entry.criterion} className="flex flex-col gap-1">
                <div className="flex min-w-0 items-start gap-2">
                  <span className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
                    {entry.criterion}.
                  </span>
                  <span className="min-w-0 flex-1">{entry.requirement ?? null}</span>
                  <Badge size="sm" variant={STATUS_VARIANTS[entry.status]}>
                    {statusLabels[entry.status]}
                  </Badge>
                </div>
                <ClampedText text={entry.evidence} />
                {entry.paths.length > 0 ? (
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    {entry.paths.map((path) => (
                      <span key={path}>{renderFilePath(path, null)}</span>
                    ))}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {review.missing_evidence.length > 0 ? (
        <section className="flex flex-col gap-2">
          <h4 className="text-xs font-medium text-muted-foreground">{gt`Missing evidence`}</h4>
          <ul className="flex list-disc flex-col gap-1 ps-5">
            {review.missing_evidence.map((missing) => (
              <li key={missing}>
                <ClampedText text={missing} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

function ClampedText({ text }: { text: string }) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const long = text.length > CLAMP_CHARACTERS || text.split("\n").length > CLAMP_LINES;
  const clamped = long && !expanded;
  return (
    <div className="flex flex-col items-start text-muted-foreground">
      <p className={clamped ? "line-clamp-3 whitespace-pre-wrap" : "whitespace-pre-wrap"}>{text}</p>
      {long ? (
        <Button type="button" variant="link" size="xs" onClick={() => setExpanded(!expanded)}>
          {expanded ? gt`Show less` : gt`Show more`}
        </Button>
      ) : null}
    </div>
  );
}
