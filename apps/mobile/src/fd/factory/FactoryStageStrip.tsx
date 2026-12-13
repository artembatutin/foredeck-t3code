import type { FactoryStageStep } from "@t3tools/client-runtime/fd/factory";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";

const STAGE_TEXT_CLASS: Record<FactoryStageStep["state"], string> = {
  done: "text-foreground",
  current: "font-t3-medium text-foreground",
  pending: "text-foreground-muted",
  failed: "font-t3-medium text-danger-foreground",
};

/** Each state has its own shape, so the strip reads without its colours: dot, bar, ring, diamond. */
const STAGE_MARK_CLASS: Record<FactoryStageStep["state"], string> = {
  done: "size-1.5 rounded-full bg-foreground-muted",
  current: "h-1.5 w-3 rounded-full bg-foreground",
  pending: "size-1.5 rounded-full border border-foreground-muted",
  failed: "size-1.5 bg-danger-foreground",
};

const DIAMOND = { transform: [{ rotate: "45deg" }] };

function StageMark({ state }: { readonly state: FactoryStageStep["state"] }) {
  return (
    <View
      className={STAGE_MARK_CLASS[state]}
      style={state === "failed" ? DIAMOND : undefined}
      importantForAccessibility="no"
    />
  );
}

/** A delivery's stages in one line, each named; state reads from the text's weight and the mark. */
export function FactoryStageStrip({ steps }: { readonly steps: ReadonlyArray<FactoryStageStep> }) {
  const gt = useGT();
  if (steps.length === 0) return null;
  return (
    <View accessibilityLabel={gt`Delivery stages`} className="flex-row flex-wrap gap-x-3 gap-y-0.5">
      {steps.map((step) => (
        <View key={step.key} className="flex-row items-center gap-1">
          <StageMark state={step.state} />
          <Text className={`text-xs ${STAGE_TEXT_CLASS[step.state]}`}>
            {step.label}
            {step.note === undefined ? null : (
              <Text className="text-xs text-foreground-muted tabular-nums"> · {step.note}</Text>
            )}
          </Text>
        </View>
      ))}
    </View>
  );
}

/** The same stages as marks alone, for a list row, which names the current one beside them. */
export function FactoryStageMarks({ steps }: { readonly steps: ReadonlyArray<FactoryStageStep> }) {
  if (steps.length === 0) return null;
  return (
    <View className="flex-row items-center gap-1" importantForAccessibility="no-hide-descendants">
      {steps.map((step) => (
        <StageMark key={step.key} state={step.state} />
      ))}
    </View>
  );
}
