import { createFileRoute } from "@tanstack/react-router";

import { FactoryRouteView, validateFactorySearch } from "~/fd/factory";

export const Route = createFileRoute("/_chat/factory")({
  validateSearch: validateFactorySearch,
  component: FactoryRoute,
});

function FactoryRoute() {
  return <FactoryRouteView search={Route.useSearch()} />;
}
