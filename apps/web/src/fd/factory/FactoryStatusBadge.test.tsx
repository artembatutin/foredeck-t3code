import type { FactoryOutcomeTone, FactoryStatusTone } from "@t3tools/client-runtime/fd/factory";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vite-plus/test";

vi.mock("../../components/ui/badge", () => ({
  Badge: (props: { variant?: string }) => <span data-variant={props.variant} />,
}));

import { FD_TONE_BADGE_VARIANT } from "../list-rows";
import {
  FACTORY_OUTCOME_TONE,
  FACTORY_STATUS_TONE,
  FactoryStatusBadge,
} from "./FactoryStatusBadge";

let renderer: ReactTestRenderer | undefined;
afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
});

const variantOf = (tone: FactoryStatusTone) => {
  act(() => {
    renderer = create(<FactoryStatusBadge presentation={{ word: tone, tone }} />);
  });
  return renderer!.root.findByType("span").props["data-variant"];
};

it("draws each delivery status in its tone's one variant, idle in the shared neutral", () => {
  for (const tone of Object.keys(FACTORY_STATUS_TONE) as FactoryStatusTone[]) {
    expect(variantOf(tone)).toBe(FD_TONE_BADGE_VARIANT[FACTORY_STATUS_TONE[tone]]);
  }
  expect(variantOf("idle")).toBe(FD_TONE_BADGE_VARIANT.neutral);
});

it("gives a neutral delivery outcome the same neutral tone as an idle status", () => {
  const neutral: FactoryOutcomeTone = "neutral";
  expect(FACTORY_OUTCOME_TONE[neutral]).toBe(FACTORY_STATUS_TONE.idle);
});
