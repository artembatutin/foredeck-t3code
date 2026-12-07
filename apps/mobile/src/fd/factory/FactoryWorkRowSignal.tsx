import { useAtomValue } from "@effect/atom-react";
import { factoryWorkRowSignal } from "@t3tools/client-runtime/fd/factory";
import type { EnvironmentId } from "@t3tools/contracts";
import { FACTORY_AUTOPILOT_LABEL } from "@t3tools/contracts/fd/factory";
import type { WorkItemRef } from "@t3tools/contracts/fd/work-management";

import { AppText as Text } from "../../components/ui/AppText";
import { factoryFleetRowsAtom } from "./state";

/**
 * What a Work list row says of its item's delivery when that waits on the owner, in the Factory
 * list's needs-you style; nothing otherwise. Reads the active fleet itself, so a recycled row
 * repaints when a delivery changes. The app's Stack passes it to the Work list.
 */
export function FactoryWorkRowSignal({
  environmentId,
  item,
}: {
  readonly environmentId: EnvironmentId;
  readonly item: { readonly ref: WorkItemRef };
}) {
  const title = factoryWorkRowSignal(useAtomValue(factoryFleetRowsAtom), {
    environmentId,
    ref: item.ref,
  });
  return title === null ? null : (
    <Text className="text-2xs font-t3-medium text-adaptive-amber-700-300" numberOfLines={1}>
      {title}
    </Text>
  );
}

// The row's Factory status says what the queue label would.
FactoryWorkRowSignal.ownedLabels = [FACTORY_AUTOPILOT_LABEL] as ReadonlyArray<string>;
