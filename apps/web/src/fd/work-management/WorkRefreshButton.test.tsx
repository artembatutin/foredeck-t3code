import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  const sourceGT = await (await import("gt-react/testing")).getGT();
  const passthrough = ({ children }: { children?: unknown }) => children ?? null;
  return { ...gt, useGT: () => sourceGT, T: passthrough, Var: passthrough };
});

import { WorkRefreshButton } from "./WorkRefreshButton";

const render = (refreshing: boolean) => {
  const html = renderToStaticMarkup(
    <WorkRefreshButton
      refreshing={refreshing}
      title="Refreshed 10:02"
      disabled={false}
      onClick={() => {}}
    />,
  );
  const button = /<button[^>]*>/.exec(html)?.[0];
  const icon = /<svg[^>]*>/.exec(html)?.[0];
  if (button === undefined || icon === undefined) throw new Error(`no refresh button in ${html}`);
  return { button, icon };
};

describe("WorkRefreshButton", () => {
  it("says it is refreshing and spins while a read over drawn rows is out", () => {
    const { button, icon } = render(true);

    expect(button).toContain('aria-label="Refreshing"');
    expect(button).toContain('aria-busy="true"');
    expect(icon).toContain("visible-animate-spin");
  });

  it("stops once the read settles", () => {
    const { button, icon } = render(false);

    expect(button).toContain('aria-label="Refresh work"');
    expect(button).not.toContain("aria-busy");
    expect(icon).not.toContain("visible-animate-spin");
    expect(button).toContain('title="Refreshed 10:02"');
  });
});
