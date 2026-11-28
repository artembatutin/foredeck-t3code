import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import type { WorkItemRef } from "@t3tools/contracts/fd/work-management";
import { T, useMessages } from "gt-react";
import { FactoryIcon } from "lucide-react";

import { Button } from "../../components/ui/button";
import { FACTORY_START_TEXT, factoryDeliverable, factoryParentDeliverable } from "./deliver";
import { useFactoryDeliverState, useFactoryStart } from "./hooks";

/**
 * Factory's path in the Work start dialog, below the thread path: what handing the item over
 * does, Deliver by the shared Deliver rule, and Deliver as parent where the destination plans.
 * Renders nothing where the item cannot be delivered. The Work route passes it in; the dialog runs
 * it under its pending state, closing on a start and showing the refusal's text otherwise.
 */
export function FactoryStartDialogAction({
  environmentId,
  projectId,
  item,
  disabled,
  run,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly item: { readonly ref: WorkItemRef };
  readonly disabled: boolean;
  readonly run: (action: () => Promise<string | null>) => Promise<void>;
}) {
  const messages = useMessages();
  const target = { environmentId, projectId, itemRef: item.ref };
  const { destination } = useFactoryDeliverState(target);
  const start = useFactoryStart();
  const input = { ...destination, environmentId, itemRef: item.ref };
  if (!factoryDeliverable(input)) return null;
  return (
    <section className="space-y-2 border-t pt-4">
      <h3 className="font-medium text-sm">{messages(FACTORY_START_TEXT.title)}</h3>
      <div className="flex items-center gap-3">
        <p className="min-w-0 flex-1 text-muted-foreground text-xs">
          {messages(FACTORY_START_TEXT.body)}
        </p>
        <Button size="sm" disabled={disabled} onClick={() => void run(() => start(target))}>
          <FactoryIcon />
          <T>Deliver</T>
        </Button>
      </div>
      {factoryParentDeliverable(input) ? (
        <div className="flex items-center gap-3">
          <p className="min-w-0 flex-1 text-muted-foreground text-xs">
            {messages(FACTORY_START_TEXT.parent)}
          </p>
          <Button
            variant="outline"
            size="sm"
            disabled={disabled}
            onClick={() => void run(() => start(target, "parent"))}
          >
            <FactoryIcon />
            <T>Deliver as parent</T>
          </Button>
        </div>
      ) : null}
    </section>
  );
}
