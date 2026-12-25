import {
  decodeFactoryReviewBlock,
  factoryFindingSeverity,
  factoryFindingsInOrder,
} from "@t3tools/client-runtime/fd/factory";
import type { FactoryAcceptanceStatus, FactoryReview } from "@t3tools/contracts/fd/factory";
import { useGT } from "gt-react-native";
import { useState, type ReactElement } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";

import { useMarkdownCodeHighlight } from "../../features/threads/markdownCodeHighlightState";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { type HighlightScheme, withTokenStarts } from "../../lib/highlights";
import { themeColorWithAlpha } from "../../lib/mobileTheme";
import { CodeBlockFrame, CodeBlockHeaderButton } from "../../native/CodeBlockFrame";
import type { NativeMarkdownTextStyle } from "../../native/SelectableMarkdownText.types";
import {
  NotVerifiedSection,
  ReviewBadge,
  type ReviewTone,
  ReviewRow,
  SeverityBadge,
} from "../review-findings";
import { factoryFindingLocation } from "./reviewCard";

const STATUS_TONES = {
  verified: "success",
  failed: "blocking",
  untested: "warning",
} as const satisfies Record<FactoryAcceptanceStatus, ReviewTone>;

/** A closed ```json fence holding a Factory review, drawn as a card; undefined leaves the native block. */
export function factoryReviewCodeBlock(
  code: string,
  textStyle: NativeMarkdownTextStyle,
  scheme: HighlightScheme,
): ReactElement | undefined {
  const review = decodeFactoryReviewBlock(code);
  return review ? (
    <FactoryReviewCodeBlock code={code} review={review} textStyle={textStyle} scheme={scheme} />
  ) : undefined;
}

function FactoryReviewCodeBlock(props: {
  readonly code: string;
  readonly review: FactoryReview;
  readonly textStyle: NativeMarkdownTextStyle;
  readonly scheme: HighlightScheme;
}) {
  const { code, textStyle } = props;
  const gt = useGT();
  const [showJson, setShowJson] = useState(false);
  return (
    <CodeBlockFrame
      label="JSON"
      textStyle={textStyle}
      actions={
        <>
          <CodeBlockHeaderButton
            icon="chevron.left.forwardslash.chevron.right"
            label={showJson ? gt`Show review` : gt`Show JSON`}
            textStyle={textStyle}
            active={showJson}
            onPress={() => setShowJson((value) => !value)}
          />
          <CodeBlockHeaderButton
            icon="doc.on.doc"
            label={gt`Copy code`}
            textStyle={textStyle}
            onPress={() => copyTextWithHaptic(code)}
          />
        </>
      }
    >
      {showJson ? (
        <JsonCode code={code} textStyle={textStyle} scheme={props.scheme} />
      ) : (
        <ReviewCard review={props.review} textStyle={textStyle} />
      )}
    </CodeBlockFrame>
  );
}

function JsonCode(props: {
  readonly code: string;
  readonly textStyle: NativeMarkdownTextStyle;
  readonly scheme: HighlightScheme;
}) {
  const { code, textStyle } = props;
  const lines = useMarkdownCodeHighlight({
    code,
    language: "json",
    theme: props.scheme,
    enabled: true,
  });
  const fontSize = textStyle.fontSize * 0.9;
  return (
    <ScrollView horizontal contentContainerStyle={styles.content}>
      <Text
        selectable
        style={{
          color: textStyle.codeColor,
          fontFamily: textStyle.monoFontFamily,
          fontSize,
          lineHeight: fontSize * 1.45,
        }}
      >
        {(lines ? withTokenStarts(lines) : undefined)?.flatMap((line, lineIndex) => [
          lineIndex > 0 ? "\n" : "",
          ...line.map(({ token, start }) => (
            <Text key={start} style={token.color ? { color: token.color } : undefined}>
              {token.content}
            </Text>
          )),
        ]) ?? code}
      </Text>
    </ScrollView>
  );
}

function ReviewCard(props: {
  readonly review: FactoryReview;
  readonly textStyle: NativeMarkdownTextStyle;
}) {
  const { review, textStyle } = props;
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
  const body = {
    color: textStyle.color,
    fontFamily: textStyle.fontFamily,
    fontSize: textStyle.fontSize * 0.9,
  };
  const heading = {
    color: themeColorWithAlpha(textStyle.color, 0.65),
    fontFamily: textStyle.fontFamily,
    fontSize: textStyle.fontSize * 0.8,
    fontWeight: "600" as const,
  };
  const mono = {
    color: textStyle.codeColor,
    fontFamily: textStyle.monoFontFamily,
    fontSize: textStyle.fontSize * 0.8,
  };
  return (
    <View style={[styles.content, styles.card]}>
      <View style={styles.row}>
        <Text style={[body, { color: textStyle.strongColor, fontWeight: "600" }]}>
          {gt`Factory review`}
        </Text>
        {review.verdict === "pass" ? (
          <ReviewBadge tone="success" label={gt({ context: "review verdict" })`Pass`} />
        ) : (
          <ReviewBadge tone="blocking" label={gt`Changes required`} />
        )}
      </View>
      {review.findings.length > 0 ? (
        <View accessibilityLabel={gt`Findings`} style={styles.section}>
          {factoryFindingsInOrder(review.findings).map((finding) => {
            const key = `finding:${finding.id}`;
            return (
              <ReviewRow
                key={key}
                badge={<SeverityBadge severity={factoryFindingSeverity(finding)} />}
                location={factoryFindingLocation(finding.file, finding.line)}
                text={finding.detail}
                expanded={toggled.has(key)}
                onPress={() => toggle(key)}
              />
            );
          })}
        </View>
      ) : null}
      {review.acceptance.length > 0 ? (
        <View accessibilityLabel={gt`Acceptance`} style={styles.section}>
          <Text style={heading}>{gt`Acceptance`}</Text>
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
                  <Text selectable style={[body, { color: textStyle.mutedColor }]}>
                    {entry.evidence}
                  </Text>
                )}
                {entry.paths.length > 0 ? (
                  <Text selectable style={mono}>
                    {entry.paths.join("\n")}
                  </Text>
                ) : null}
              </ReviewRow>
            );
          })}
        </View>
      ) : null}
      <NotVerifiedSection items={review.missing_evidence} />
    </View>
  );
}

const styles = StyleSheet.create({
  content: { padding: 12 },
  card: { gap: 16 },
  section: { gap: 8 },
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
});
