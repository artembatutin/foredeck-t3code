import { decodeFactoryReviewBlock } from "@t3tools/client-runtime/fd/factory";
import type {
  FactoryAcceptanceStatus,
  FactoryFindingSeverity,
  FactoryReview,
} from "@t3tools/contracts/fd/factory";
import { useGT } from "gt-react-native";
import { useState, type ReactElement } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { StatusPill } from "../../components/StatusPill";
import { useMarkdownCodeHighlight } from "../../features/threads/markdownCodeHighlightState";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { type HighlightScheme, withTokenStarts } from "../../lib/highlights";
import { themeColorWithAlpha } from "../../lib/mobileTheme";
import { CodeBlockFrame, CodeBlockHeaderButton } from "../../native/CodeBlockFrame";
import type { NativeMarkdownTextStyle } from "../../native/SelectableMarkdownText.types";
import {
  factoryFindingLocation,
  factoryReviewFindingGroups,
  isLongReviewText,
  REVIEW_CLAMP_LINES,
} from "./reviewCard";

const TONES = {
  success: ["bg-adaptive-emerald-500-a12-a16", "text-adaptive-emerald-700-300"],
  error: ["bg-danger", "text-danger-foreground"],
  warning: ["bg-warning", "text-warning-foreground"],
  neutral: ["bg-subtle", "text-foreground-secondary"],
} as const;
const STATUS_TONES = {
  verified: "success",
  failed: "error",
  untested: "warning",
} as const satisfies Record<FactoryAcceptanceStatus, keyof typeof TONES>;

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
          <Pill tone="success" label={gt({ context: "review verdict" })`Pass`} />
        ) : (
          <Pill tone="error" label={gt`Changes required`} />
        )}
      </View>
      {factoryReviewFindingGroups(review).map(({ severity, findings }) => (
        <View key={severity} style={styles.section}>
          <Text style={heading}>{severityHeading(severity, findings.length)}</Text>
          {findings.map((finding) => (
            <View key={finding.id} style={styles.entry}>
              <View style={[styles.row, styles.wrap]}>
                <Pill
                  tone={finding.required ? "warning" : "neutral"}
                  label={finding.required ? gt`Required` : gt`Optional`}
                />
                <Text selectable style={[mono, styles.shrink]}>
                  {factoryFindingLocation(finding.file, finding.line)}
                </Text>
              </View>
              <ClampedText text={finding.detail} textStyle={textStyle} />
            </View>
          ))}
        </View>
      ))}
      {review.acceptance.length > 0 ? (
        <View style={styles.section}>
          <Text style={heading}>{gt`Acceptance`}</Text>
          {review.acceptance.map((entry) => (
            <View key={entry.criterion} style={styles.entry}>
              <View style={[styles.row, styles.top]}>
                <Text style={mono}>{entry.criterion}.</Text>
                <Text selectable style={[body, styles.grow]}>
                  {entry.requirement ?? ""}
                </Text>
                <Pill tone={STATUS_TONES[entry.status]} label={statusLabels[entry.status]} />
              </View>
              <ClampedText text={entry.evidence} textStyle={textStyle} />
              {entry.paths.length > 0 ? (
                <Text selectable style={mono}>
                  {entry.paths.join("\n")}
                </Text>
              ) : null}
            </View>
          ))}
        </View>
      ) : null}
      {review.missing_evidence.length > 0 ? (
        <View style={styles.section}>
          <Text style={heading}>{gt`Missing evidence`}</Text>
          {review.missing_evidence.map((missing) => (
            <View key={missing} style={[styles.row, styles.top]}>
              <Text style={body}>•</Text>
              <View style={styles.grow}>
                <ClampedText text={missing} textStyle={textStyle} />
              </View>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

function Pill(props: { readonly tone: keyof typeof TONES; readonly label: string }) {
  const [pillClassName, textClassName] = TONES[props.tone];
  return (
    <StatusPill
      label={props.label}
      size="compact"
      pillClassName={pillClassName}
      textClassName={textClassName}
    />
  );
}

function ClampedText(props: {
  readonly text: string;
  readonly textStyle: NativeMarkdownTextStyle;
}) {
  const { text, textStyle } = props;
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const long = isLongReviewText(text);
  const fontSize = textStyle.fontSize * 0.9;
  return (
    <View style={styles.clamp}>
      <Text
        selectable
        numberOfLines={long && !expanded ? REVIEW_CLAMP_LINES : undefined}
        style={{
          color: textStyle.mutedColor,
          fontFamily: textStyle.fontFamily,
          fontSize,
          lineHeight: fontSize * 1.4,
        }}
      >
        {text}
      </Text>
      {long ? (
        <Pressable accessibilityRole="button" hitSlop={8} onPress={() => setExpanded(!expanded)}>
          <Text style={{ color: textStyle.linkColor, fontSize }}>
            {expanded ? gt`Show less` : gt`Show more`}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  content: { padding: 12 },
  card: { gap: 16 },
  section: { gap: 8 },
  entry: { gap: 4 },
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  wrap: { flexWrap: "wrap" },
  top: { alignItems: "flex-start" },
  grow: { flex: 1, minWidth: 0 },
  shrink: { flexShrink: 1 },
  clamp: { alignItems: "flex-start", gap: 2 },
});
