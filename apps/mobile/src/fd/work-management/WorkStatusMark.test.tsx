/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

// The mark's paths as DOM elements, so what it draws can be read.
vi.mock("react-native-svg", () => ({
  default: (props: { children?: ReactNode; colorClassName?: string; testID?: string }) => (
    <svg data-tint={props.colorClassName} data-testid={props.testID}>
      {props.children}
    </svg>
  ),
  Path: (props: { d: string }) => <path d={props.d} />,
}));
vi.mock("uniwind", () => ({ withUniwind: <T,>(component: T) => component }));
vi.mock("./state", () => ({ useWorkSupport: () => new Map(), workEnvironment: {} }));

import { WorkStatusMark } from "./WorkStatusMark";

const workflow = [
  { id: "1", name: "Backlog", status: "todo" },
  { id: "2", name: "In Draft", status: "todo" },
  { id: "3", name: "Open", status: "todo" },
  { id: "4", name: "Reopened", status: "todo" },
] as const;

const drawn = (name: string) =>
  renderToStaticMarkup(
    <WorkStatusMark status={{ status: "todo", name }} workflow={workflow} size={20} />,
  );
const paths = (markup: string) => markup.replace(/ data-[a-z]+="[^"]*"/g, "");
const tint = (markup: string) => /data-tint="([^"]*)"/.exec(markup)?.[1];

describe("a mobile status mark", () => {
  it("draws two statuses of one family apart, in the family's one colour", () => {
    expect(paths(drawn("Backlog"))).not.toBe(paths(drawn("In Draft")));
    expect(paths(drawn("Open"))).not.toBe(paths(drawn("Reopened")));
    expect(tint(drawn("Backlog"))).toBe(tint(drawn("In Draft")));
    expect(tint(drawn("Open"))).toBe(tint(drawn("Reopened")));
  });

  it("draws a status as web marks it", () => {
    expect(drawn("In Draft")).toContain('data-testid="status-mark-draft-1"');
    expect(drawn("Reopened")).toContain('data-testid="status-mark-todo-1"');
  });
});
