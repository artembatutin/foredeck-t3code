import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import { changeRequestTermKind } from "../../../lib/changeRequestTerm";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { msg, plural, part, select } from "gt-react-native";
import type { ComponentProps } from "react";
import { View } from "react-native";
import { Button } from "../../../components/ui/Button";
import type { MessageResolver } from "../../../i18n/messages";
import type { FeatureBranchBlocker } from "../../../state/use-selected-thread-git-actions";

export function SheetActionButton(props: {
  readonly icon: ComponentProps<typeof SymbolView>["name"];
  readonly label: string;
  readonly disabled?: boolean;
  readonly tone?: "primary" | "secondary" | "danger";
  readonly onPress: () => void;
}) {
  return (
    <View className="flex-1">
      <Button {...props} fullWidth />
    </View>
  );
}

export function menuItemIconName(
  icon: "commit" | "push" | "pr",
): ComponentProps<typeof SymbolView>["name"] {
  if (icon === "commit") return "checkmark.circle";
  if (icon === "push") return "arrow.up.circle";
  return "arrow.up.right.circle";
}

/** The default-branch line when a new branch cannot be created; null keeps the offer of one. */
export function defaultBranchBlockedNotice(
  featureBranchBlocker: FeatureBranchBlocker | null,
  resolve: MessageResolver,
): string | null {
  if (featureBranchBlocker === "cannot-operate-thread") {
    return resolve(
      msg("You’re on the default branch. This connection cannot change the thread’s branch."),
    );
  }
  if (featureBranchBlocker === "turn-running") {
    return resolve(
      msg("You’re on the default branch. The branch cannot change while a turn is running."),
    );
  }
  return null;
}

export function statusSummary(
  gitStatus: {
    readonly isRepo?: boolean;
    readonly hasWorkingTreeChanges?: boolean;
    readonly workingTree?: {
      readonly files: readonly { readonly path: string }[];
      readonly fileCount?: number | undefined;
    };
    readonly aheadCount?: number;
    readonly behindCount?: number;
    readonly pr?: { readonly state?: string; readonly number?: number } | null;
    readonly sourceControlProvider?: { readonly kind: string } | null;
  } | null,
  resolve: MessageResolver,
  error?: string | null,
): string {
  if (!gitStatus) {
    return error
      ? resolve(msg`Could not read branch status: ${{ error }}`)
      : resolve(msg("Loading branch status\u2026"));
  }

  if (!gitStatus.isRepo) {
    return resolve(msg("Not a git repository"));
  }

  const parts: string[] = [];
  if (gitStatus.hasWorkingTreeChanges) {
    const fileCount = gitStatus.workingTree?.fileCount ?? gitStatus.workingTree?.files.length ?? 0;
    parts.push(
      resolve(
        msg`${plural(
          { count: fileCount },
          {
            one: part`${{ count: fileCount }} file changed`,
            other: part`${{ count: fileCount }} files changed`,
          },
        )}`,
      ),
    );
  } else {
    parts.push(resolve(msg({ context: "git working tree has no changes" })`Clean`));
  }
  if ((gitStatus.aheadCount ?? 0) > 0) {
    parts.push(
      resolve(
        msg`${plural(
          { count: gitStatus.aheadCount ?? 0 },
          {
            one: part`${{ count: gitStatus.aheadCount ?? 0 }} ahead`,
            other: part`${{ count: gitStatus.aheadCount ?? 0 }} ahead`,
          },
        )}`,
      ),
    );
  }
  if ((gitStatus.behindCount ?? 0) > 0) {
    parts.push(
      resolve(
        msg`${plural(
          { count: gitStatus.behindCount ?? 0 },
          {
            one: part`${{ count: gitStatus.behindCount ?? 0 }} behind`,
            other: part`${{ count: gitStatus.behindCount ?? 0 }} behind`,
          },
        )}`,
      ),
    );
  }
  if (gitStatus.pr?.state === "open") {
    const term = changeRequestTermKind(
      sourceControlClients.get(gitStatus.sourceControlProvider?.kind).changeRequest,
    );
    parts.push(
      resolve(
        msg`${select(
          { term },
          {
            mr: part`MR #${{ number: gitStatus.pr.number }} open`,
            cr: part`change request #${{ number: gitStatus.pr.number }} open`,
            other: part`PR #${{ number: gitStatus.pr.number }} open`,
          },
        )}`,
      ),
    );
  }

  return parts.join(" \u00b7 ");
}
