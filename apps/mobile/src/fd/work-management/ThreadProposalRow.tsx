import { workProposalHeading } from "@t3tools/client-runtime/fd/work-management";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useNavigation } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useEnvironmentQuery } from "../../state/query";
import { useWorkReadable, useWorkSupport, workEnvironment } from "./state";

/**
 * A thread's open proposal of Work items, as one row with its linked items that opens the sheet to
 * pick and create from. Nothing without an open proposal or on a server without proposals.
 */
export function ThreadProposalRow(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const readable = useWorkReadable(props.environmentId);
  const support = useWorkSupport().get(props.environmentId);
  if (!readable || support?.features.has("proposals") !== true) return null;
  return <OpenProposalRow {...props} />;
}

function OpenProposalRow(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const navigation = useNavigation();
  const gt = useGT();
  const m = useMessages();
  const query = useEnvironmentQuery(
    workEnvironment.proposal({
      environmentId: props.environmentId,
      input: { threadId: props.threadId },
    }),
  );
  const proposal = query.data?.proposal ?? null;
  if (proposal === null || proposal.state !== "open") return null;
  const count = proposal.entries.length;
  const created = proposal.entries.filter((entry) => entry.outcome?.type === "created").length;
  const heading = workProposalHeading(count, m);
  const progress = created === 0 ? null : gt`${{ created }} of ${{ count }} created`;
  return (
    <View className="flex-row px-4 py-1">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={progress === null ? heading : `${heading}, ${progress}`}
        hitSlop={8}
        className="h-7 max-w-full flex-row items-center gap-1.5 rounded-full bg-subtle px-2.5 active:opacity-70"
        onPress={() =>
          navigation.navigate("WorkProposal", {
            environmentId: props.environmentId,
            threadId: props.threadId,
          })
        }
      >
        <SymbolView name="list.number" size={13} tintColorClassName="accent-icon-muted" />
        <Text className="shrink text-xs font-t3-medium text-foreground-muted" numberOfLines={1}>
          {heading}
          {progress === null ? null : (
            <Text className="text-foreground-tertiary"> · {progress}</Text>
          )}
        </Text>
      </Pressable>
    </View>
  );
}
