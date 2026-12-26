import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useEnvironmentQuery } from "../../state/query";
import { useVerdictLabel } from "./parts";
import { agentReviewEnvironment, useAgentReviewSupported } from "./state";

/**
 * A review thread's open review proposal, as one row with its verdict and concern count that
 * opens the sheet to post or discard them. Nothing without an open review or on a server
 * without Agent review.
 */
export function ThreadReviewRow(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  if (!useAgentReviewSupported(props.environmentId)) return null;
  return <OpenReviewRow {...props} />;
}

function OpenReviewRow(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const navigation = useNavigation();
  const gt = useGT();
  const verdictLabel = useVerdictLabel();
  const query = useEnvironmentQuery(
    agentReviewEnvironment.proposal({
      environmentId: props.environmentId,
      input: { threadId: props.threadId },
    }),
  );
  const proposal = query.data?.proposal ?? null;
  if (proposal === null || proposal.state !== "open") return null;
  const heading = gt`Agent review · ${{ count: proposal.concerns.length }}`;
  const verdict = verdictLabel(proposal.verdict);
  return (
    <View className="flex-row px-4 py-1">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${heading}, ${verdict}`}
        hitSlop={8}
        className="h-7 max-w-full flex-row items-center gap-1.5 rounded-full bg-subtle px-2.5 active:opacity-70"
        onPress={() =>
          navigation.navigate("AgentReview", {
            environmentId: props.environmentId,
            threadId: props.threadId,
          })
        }
      >
        <SymbolView name="stethoscope" size={13} tintColorClassName="accent-icon-muted" />
        <Text className="shrink text-xs font-t3-medium text-foreground-muted" numberOfLines={1}>
          {heading}
          <Text
            className={
              proposal.verdict === "request-changes"
                ? "text-danger-foreground"
                : "text-foreground-tertiary"
            }
          >
            {" · "}
            {verdict}
          </Text>
        </Text>
      </Pressable>
    </View>
  );
}
