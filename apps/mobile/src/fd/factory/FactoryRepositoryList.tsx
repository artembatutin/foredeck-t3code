import {
  factoryRepositoryMergeStop,
  type FactoryRepositoryRow,
  factoryRepositoryStateLabel,
} from "@t3tools/client-runtime/fd/factory";
import type { FactoryDelivery } from "@t3tools/contracts/fd/factory";
import { useGT, useMessages } from "gt-react-native";
import { View } from "react-native";

import { ListRow } from "../../components/ui/ListRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListSection } from "../../components/ui/ListSection";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";

/**
 * A delivery's pull requests, one row per repository it changed in merge order, each opening its
 * pull request. Nothing for a delivery of one repository, whose card already links its one.
 */
export function FactoryRepositoryList({
  delivery,
  rows,
}: {
  /** Its row in the project's deliveries, for whether a merge stopped part way. */
  readonly delivery: Pick<FactoryDelivery, "status" | "blockReason"> | undefined;
  readonly rows: ReadonlyArray<FactoryRepositoryRow>;
}) {
  const gt = useGT();
  const messages = useMessages();
  if (rows.length < 2) return null;
  const stop = delivery === undefined ? null : factoryRepositoryMergeStop(delivery, rows);
  return (
    <ListSection title={gt`Pull requests`}>
      {rows.map((row, index) => {
        const label = row.name ?? row.key;
        const state = factoryRepositoryStateLabel(row, stop, messages);
        const url = row.pullRequest?.url ?? null;
        const number = row.pullRequest === null ? undefined : `#${row.pullRequest.number}`;
        return (
          <View key={row.key} className={index === 0 ? undefined : "border-t border-border-subtle"}>
            {url === null ? (
              <ListRowLayout
                label={label}
                {...(number === undefined ? {} : { description: number })}
                detail={state}
              />
            ) : (
              <ListRow
                label={label}
                {...(number === undefined ? {} : { description: number })}
                detail={state}
                onPress={() => void tryOpenExternalUrl(url, "pull-request")}
              />
            )}
          </View>
        );
      })}
    </ListSection>
  );
}
