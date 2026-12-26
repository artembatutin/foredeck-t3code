import { useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import { msg, type Msg } from "gt-i18n";

import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { PullRequestsScreen } from "../pull-requests/PullRequestsScreen.tsx";
import { WorkflowsScreen } from "../workflows/WorkflowsScreen.tsx";

export type ForgeList = "pulls" | "workflows";

export const forgeListAtom = Atom.make<ForgeList>("pulls").pipe(Atom.keepAlive);

export function selectForgeList(list: ForgeList): void {
  appAtomRegistry.set(forgeListAtom, list);
}

const LABELS: Record<ForgeList, string | Msg> = {
  pulls: msg("Pull requests"),
  workflows: msg({ context: "navigation tab, durable workflow runs" })`Workflows`,
};

/** The forge tab's leading title, a dropdown between pull requests and workflows. */
export function useForgeListTitle(list: ForgeList) {
  const m = useMessages();
  return {
    text: m(LABELS[list]),
    menu: {
      items: (Object.keys(LABELS) as ForgeList[]).map((id) => ({
        id,
        title: m(LABELS[id]),
        group: m(msg({ context: "menu section, pull requests or issues" })`List`),
        on: id === list,
      })),
      onSelect: (id: string) => selectForgeList(id as ForgeList),
    },
  };
}

/** The forge tab root: pull requests or workflows, switched from the title menu. */
export function ForgeListScreen() {
  const list = useAtomValue(forgeListAtom);
  return list === "workflows" ? <WorkflowsScreen /> : <PullRequestsScreen />;
}
