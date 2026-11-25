import type { AssignmentTone, IdeaStage } from "@t3tools/client-runtime/fd/assistant";
import { useNavigation } from "@react-navigation/native";
import type { ReactNode } from "react";
import { View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { StatusPill } from "../../components/StatusPill";
import { AppBar } from "../../components/ui/AppBar";
import type { AppBarMenu } from "../../components/ui/AppBar.types";
import { AppText as Text } from "../../components/ui/AppText";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";

const TONE_CLASSES = {
  success: ["bg-adaptive-emerald-500-a12-a16", "text-adaptive-emerald-700-300"],
  error: ["bg-danger", "text-danger-foreground"],
  warning: ["bg-warning", "text-warning-foreground"],
  neutral: ["bg-subtle", "text-foreground-secondary"],
} as const satisfies Record<AssignmentTone, readonly [string, string]>;

const STAGE_TONES: Record<IdeaStage["stage"], AssignmentTone> = {
  discussion: "neutral",
  capturing: "neutral",
  captured: "neutral",
  unconfirmed: "warning",
  delivery: "success",
};

export function TonePill({ label, tone }: { label: string; tone: AssignmentTone }) {
  const [pillClassName, textClassName] = TONE_CLASSES[tone];
  return (
    <StatusPill
      label={label}
      size="compact"
      pillClassName={pillClassName}
      textClassName={textClassName}
    />
  );
}

export function StagePill({ stage }: { stage: IdeaStage }) {
  return <TonePill label={stage.label} tone={STAGE_TONES[stage.stage]} />;
}

/** One labelled fact inside a list section, whose value may run over several lines. */
export function FactRow({ label, value }: { label: string; value: string }) {
  return (
    <View className="gap-0.5 px-4 py-3" accessible accessibilityLabel={`${label}: ${value}`}>
      <Text textRole="footnote" className="text-foreground-muted">
        {label}
      </Text>
      <Text selectable textRole="body" className="text-foreground">
        {value}
      </Text>
    </View>
  );
}

/** Plain lines inside a list section, as the server wrote them. */
export function TextRows({
  lines,
  muted = false,
}: {
  lines: ReadonlyArray<string>;
  muted?: boolean;
}) {
  return (
    <View className="gap-2 px-4 py-3">
      {lines.map((line) => (
        <Text
          key={line}
          selectable
          textRole={muted ? "footnote" : "body"}
          className={muted ? "text-foreground-muted" : "text-foreground"}
        >
          {line}
        </Text>
      ))}
    </View>
  );
}

/** An Assistant page: its bar, one scrolling column of sections and an optional pinned action. */
export function AssistantPage(props: {
  readonly title: string;
  readonly subtitle?: string | null;
  readonly menus?: ReadonlyArray<AppBarMenu>;
  readonly refreshing?: boolean;
  readonly onRefresh?: () => void;
  readonly onBack?: () => void;
  /** Unsaved work guards leaving, so Back and the swipe go through `usePreventRemove`. */
  readonly guardBack?: boolean;
  readonly footer?: ReactNode;
  readonly children: ReactNode;
}) {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const bottom = Math.max(insets.bottom, 18);
  return (
    <KeyboardAvoidingView automaticOffset behavior="height" className="flex-1 bg-screen">
      <AppBar
        title={props.title}
        subtitle={props.subtitle}
        menus={props.menus}
        onBack={props.onBack ?? (() => navigation.goBack())}
        guardBack={props.guardBack}
        hideBottomBorder
      />
      <ScreenContent surface="screen">
        <ScreenScrollView
          className="flex-1"
          contentInsetAdjustmentBehavior="automatic"
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="interactive"
          contentContainerClassName="gap-6 px-5 pt-4"
          contentContainerStyle={{ paddingBottom: props.footer ? 24 : bottom + 18 }}
          refreshControl={
            props.onRefresh ? (
              <RefreshControl refreshing={props.refreshing ?? false} onRefresh={props.onRefresh} />
            ) : undefined
          }
        >
          {props.children}
        </ScreenScrollView>
        {props.footer ? (
          <View className="gap-2 px-5 pt-3" style={{ paddingBottom: bottom }}>
            {props.footer}
          </View>
        ) : null}
      </ScreenContent>
    </KeyboardAvoidingView>
  );
}
