import type {
  FactoryStatusPresentation,
  FactoryStatusTone,
} from "@t3tools/client-runtime/fd/factory";

import type { ComponentProps } from "react";

import { Badge } from "../../components/ui/badge";

type BadgeProps = ComponentProps<typeof Badge>;

const VARIANT: Record<FactoryStatusTone, BadgeProps["variant"]> = {
  yours: "warning",
  working: "info",
  idle: "outline",
  finished: "success",
};

/** A delivery's status word in its tone, the same on every surface. */
export function FactoryStatusBadge({
  presentation,
}: {
  readonly presentation: Pick<FactoryStatusPresentation, "word" | "tone">;
}) {
  return <Badge variant={VARIANT[presentation.tone]}>{presentation.word}</Badge>;
}
