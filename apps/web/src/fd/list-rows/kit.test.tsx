import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vite-plus/test";

vi.mock("../../components/ui/badge", () => ({
  Badge: (props: { variant?: string }) => <span data-variant={props.variant} />,
}));

import { FD_TONE_BADGE_VARIANT, FdToneBadge, type FdTone } from "./index";

let renderer: ReactTestRenderer | undefined;
afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
});

it("gives each tone one badge variant, no two tones the same", () => {
  const variants = Object.values(FD_TONE_BADGE_VARIANT);
  expect(new Set(variants).size).toBe(variants.length);
  expect(FD_TONE_BADGE_VARIANT.neutral).toBe("outline");
});

it("draws a tone's badge in its variant", () => {
  const tones = Object.keys(FD_TONE_BADGE_VARIANT) as FdTone[];
  act(() => {
    renderer = create(
      <>
        {tones.map((tone) => (
          <FdToneBadge key={tone} tone={tone}>
            {tone}
          </FdToneBadge>
        ))}
      </>,
    );
  });
  expect(renderer!.root.findAllByType("span").map((node) => node.props["data-variant"])).toEqual(
    tones.map((tone) => FD_TONE_BADGE_VARIANT[tone]),
  );
});
