import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const history = vi.hoisted(() => ({ entry: undefined as string | undefined }));
vi.mock("@tanstack/react-router", () => ({
  useLocation: ({ select }: { select: (location: object) => unknown }) =>
    select({ state: { __TSR_key: history.entry } }),
}));

const { useFactoryPageScroll } = await import("./pageScroll");

/** The Factory page's scroll area on one history entry, as the page wires it. */
const visit = (entry: string) => {
  history.entry = entry;
  const element = { scrollTop: 0 } as HTMLElement;
  const scroll = useFactoryPageScroll();
  scroll.restore(element);
  return {
    element,
    scrollTo: (top: number) => {
      element.scrollTop = top;
      scroll.onScroll({ currentTarget: element });
    },
  };
};

afterEach(() => {
  history.entry = undefined;
});

describe("the Factory page's scroll position", () => {
  it("comes back where it was on the same history entry, as Back and closing an item return", () => {
    visit("entry-1").scrollTo(640);
    expect(visit("entry-1").element.scrollTop).toBe(640);
  });

  it("starts at the top on a new visit", () => {
    visit("entry-2").scrollTo(300);
    expect(visit("entry-3").element.scrollTop).toBe(0);
  });
});
