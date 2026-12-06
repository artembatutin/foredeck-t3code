import { createFileRoute } from "@tanstack/react-router";

import {
  FactoryCreateAction,
  FactoryItemSection,
  FactoryStartDialogAction,
  FactoryThreadDeliveries,
  FactoryThreadSignal,
  FactoryWorkRowSignal,
} from "~/fd/factory";
import { validateWorkSearch, WorkRouteView } from "~/fd/work-management";

export const Route = createFileRoute("/_chat/work")({
  validateSearch: validateWorkSearch,
  component: WorkRoute,
});

function WorkRoute() {
  return (
    <WorkRouteView
      search={Route.useSearch()}
      itemSection={FactoryItemSection}
      startAction={FactoryStartDialogAction}
      createAction={FactoryCreateAction}
      rowSignal={FactoryWorkRowSignal}
      threadSignal={FactoryThreadSignal}
      threadDeliveries={FactoryThreadDeliveries}
    />
  );
}
