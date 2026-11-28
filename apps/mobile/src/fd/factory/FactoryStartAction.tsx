import {
  FACTORY_START_TEXT,
  factoryDeliverable,
  type FactoryDeliveryKind,
  factoryParentDeliverable,
} from "@t3tools/client-runtime/fd/factory";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import type { WorkItemRef } from "@t3tools/contracts/fd/work-management";
import { useNavigation } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { Button } from "../../components/ui/Button";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListSection } from "../../components/ui/ListSection";
import { useFactoryDeliverState, useFactoryStart } from "./useFactoryDeliver";

export interface FactoryStartActionProps {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly item: { readonly ref: WorkItemRef };
  /** The sheet that offers it is busy. */
  readonly disabled: boolean;
  /** Runs a start under the sheet's pending state: null closes the sheet, a text is shown by it. */
  readonly run: (action: () => Promise<string | null>) => Promise<void>;
}

/**
 * Factory's path in the Work start sheet, below the thread path: what handing the item over does,
 * Deliver by the shared Deliver rule, and Deliver as parent where the destination plans. Renders
 * nothing where the item cannot be delivered. The app's Stack passes it to the Work item screen,
 * so Work never imports Factory.
 */
export function FactoryStartAction({
  environmentId,
  projectId,
  item,
  disabled,
  run,
}: FactoryStartActionProps) {
  const navigation = useNavigation();
  const gt = useGT();
  const messages = useMessages();
  const target = { environmentId, projectId, itemRef: item.ref };
  const { destination } = useFactoryDeliverState(target);
  const start = useFactoryStart();
  const [pending, setPending] = useState<FactoryDeliveryKind | null>(null);
  // The sheet shows the refusal's text; only the way to fix this one is offered here.
  const [notConfigured, setNotConfigured] = useState(false);
  const input = { ...destination, environmentId, itemRef: item.ref };
  if (!factoryDeliverable(input)) return null;

  const deliver = (kind: FactoryDeliveryKind) => {
    setPending(kind);
    setNotConfigured(false);
    return run(async () => {
      const refused = await start(target, kind);
      setPending(null);
      setNotConfigured(refused?.notConfigured === true);
      return refused?.message ?? null;
    });
  };
  const busy = disabled || pending !== null;

  return (
    <View className="gap-3">
      <ListSection
        title={messages(FACTORY_START_TEXT.title)}
        footer={messages(FACTORY_START_TEXT.body)}
      >
        <ListActionRow
          icon="hammer"
          label={gt("Deliver", { $context: "verb, start a Factory delivery of this item" })}
          loading={pending === "single"}
          disabled={busy}
          onPress={() => void deliver("single")}
        />
        {factoryParentDeliverable(input) ? (
          <View className="border-t border-border-subtle">
            <ListActionRow
              icon="flowchart"
              label={gt("Deliver as parent")}
              description={messages(FACTORY_START_TEXT.parent)}
              loading={pending === "parent"}
              disabled={busy}
              onPress={() => void deliver("parent")}
            />
          </View>
        ) : null}
      </ListSection>
      {notConfigured ? (
        <Button
          label={gt("Open Factory settings")}
          icon="gearshape"
          onPress={() => navigation.navigate("FactorySettings", { environmentId, projectId })}
        />
      ) : null}
    </View>
  );
}
