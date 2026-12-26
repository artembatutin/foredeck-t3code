import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { PullRequestListEmptyState } from "./PullRequestListEmptyState";

function emptyState(input: { query: string; filtered: boolean }) {
  return renderToStaticMarkup(
    <PullRequestListEmptyState
      {...input}
      searching={false}
      listErrors={[]}
      hasProjects
      canLoadMore={false}
      loadingMore={false}
      refreshing={false}
      onClearQuery={() => {}}
      onLoadMore={() => {}}
      onRefresh={() => {}}
    />,
  );
}

describe("PullRequestListEmptyState", () => {
  it("asks to widen the filters when a search under them finds nothing", () => {
    const html = emptyState({ query: "2983", filtered: true });

    expect(html).toContain("Widen the state, involvement or project filter to see more.");
    expect(html).not.toContain("search by number");
    expect(html).toContain("2983");
  });

  it("keeps the search hint when no filter narrows the search", () => {
    const html = emptyState({ query: "2983", filtered: false });

    expect(html).toContain("search by number, author or");
    expect(html).not.toContain("Widen the state");
  });
});
