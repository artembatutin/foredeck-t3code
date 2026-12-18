import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { usePullRequestCoversList } from ".";

function Page({ width }: { width: number }) {
  const { area, narrow } = usePullRequestCoversList();
  return (
    <div ref={area} style={{ width }}>
      {narrow ? "covers" : "beside"}
    </div>
  );
}

describe("usePullRequestCoversList", () => {
  it("covers the list only while the page is too narrow for both", async () => {
    await using screen = await render(<Page width={1000} />);
    expect(screen.container.textContent).toBe("beside");
    await screen.rerender(<Page width={700} />);
    await vi.waitFor(() => expect(screen.container.textContent).toBe("covers"));
    await screen.rerender(<Page width={1000} />);
    await vi.waitFor(() => expect(screen.container.textContent).toBe("beside"));
  });
});
