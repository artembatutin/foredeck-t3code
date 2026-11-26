import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { WorkStatus } from "@t3tools/contracts/fd/work-management";
import { useNavigation } from "@react-navigation/native";
import { msg, useGT } from "gt-react-native";
import { Children, type ReactNode } from "react";
import { Platform, Pressable, View } from "react-native";

import { type AppSymbolName, SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { ControlPill } from "../../components/ui/ControlPill";
import { EmptyState } from "../../components/ui/EmptyState";
import { FitSheet } from "../../components/ui/FitSheet";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { Menu } from "../../components/ui/Menu";
import type { MenuProps } from "../../components/ui/Menu.types";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { m } from "../../i18n/messages";

export const STATUS_LABELS: Record<WorkStatus, string> = {
  todo: msg("To do", { $context: "work item status" }),
  in_progress: msg("In progress", { $context: "work item status" }),
  done: msg("Done", { $context: "work item status" }),
  cancelled: msg("Cancelled", { $context: "work item status" }),
  unknown: msg("Unknown", { $context: "work item status" }),
};

/** The symbol a list row leads with for an item's status, as pull request rows do. */
export const STATUS_SYMBOLS: Record<
  WorkStatus,
  { readonly icon: AppSymbolName; readonly tint: string }
> = {
  todo: { icon: "circle", tint: "accent-icon-muted" },
  in_progress: { icon: "circle.inset.filled", tint: "accent-primary-text" },
  done: { icon: "checkmark.circle", tint: "accent-adaptive-emerald-600-400" },
  cancelled: { icon: "xmark.circle.fill", tint: "accent-icon-muted" },
  unknown: { icon: "circle.dashed", tint: "accent-icon-muted" },
};

/** The message a failed Work command shows: the server's own text. */
export function workCommandError(result: {
  readonly cause: Parameters<typeof squashAtomCommandFailure>[0]["cause"];
}): string {
  const error = squashAtomCommandFailure(result);
  return error instanceof Error && error.message.trim().length > 0
    ? error.message
    : m(msg("The Work request failed."));
}

/** Shown where this device was paired before Work; passive surfaces show nothing instead. */
export function WorkRepairNotice() {
  const gt = useGT();
  return (
    <View className="flex-1 justify-center bg-screen">
      <EmptyState
        variant="plain"
        title={gt("This connection cannot read Work")}
        detail={gt(
          "It was paired before Work existed. Pair this device again from a session that has Work access.",
        )}
      />
    </View>
  );
}

/** A Work action button; `primary` marks the one action a form or draft exists for. */
export function Action({
  label,
  disabled = false,
  primary = false,
  onPress,
}: {
  label: string;
  disabled?: boolean;
  primary?: boolean;
  onPress: () => void;
}) {
  return (
    <ControlPill
      label={label}
      variant={primary ? "primary" : "pill"}
      disabled={disabled}
      onPress={onPress}
      // The primary variant and Android's Material button draw their own disabled state.
      className={disabled && !primary && Platform.OS !== "android" ? "opacity-40" : undefined}
    />
  );
}

/** The rows of a list section, with a hairline between them. */
export function Rows({ children }: { readonly children: ReactNode }) {
  return Children.toArray(children).map((child, index) => (
    // oxlint-disable-next-line react/no-array-index-key -- Children.toArray already keys each child; the wrapper only adds the separator
    <View key={index} className={index === 0 ? undefined : "border-t border-border-subtle"}>
      {child}
    </View>
  ));
}

/** A list row that opens a native menu of choices for one field. */
export function MenuRow(props: {
  readonly label: string;
  readonly detail: string;
  readonly accessibilityLabel: string;
  readonly actions: MenuProps["actions"];
  readonly onSelect: (id: string) => void;
}) {
  return (
    <Menu
      title={props.accessibilityLabel}
      actions={props.actions}
      onPressAction={({ nativeEvent }) => props.onSelect(nativeEvent.event)}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${props.accessibilityLabel}, ${props.detail}`}
        className="bg-grouped-card active:bg-row-hover"
      >
        <ListRowLayout
          label={props.label}
          detail={props.detail}
          accessory={
            <SymbolView name="chevron.down" size={14} tintColorClassName="accent-chevron" />
          }
        />
      </Pressable>
    </Menu>
  );
}

/** A labelled form field with an optional hint under it. */
export function Field({
  label,
  hint,
  children,
}: {
  readonly label: string;
  readonly hint?: string;
  readonly children: ReactNode;
}) {
  return (
    <View className="gap-1.5">
      <Text className="px-1 text-sm font-t3-medium text-foreground-muted">{label}</Text>
      {children}
      {hint ? <Text className="px-1 text-xs text-foreground-muted">{hint}</Text> : null}
    </View>
  );
}

/** The body of a Work sheet route: a header that closes it, one scrolling form, a footer. */
export function WorkSheet(props: {
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly busy?: boolean;
  readonly footer?: ReactNode;
  readonly children: ReactNode;
}) {
  const navigation = useNavigation();
  return (
    <FitSheet
      avoidsKeyboard
      header={
        <SheetHeader
          title={props.title}
          {...(props.subtitle === undefined ? {} : { subtitle: props.subtitle })}
          onCancel={() => navigation.goBack()}
          dismissDisabled={props.busy}
        />
      }
      footer={props.footer}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="interactive"
      contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 16, paddingBottom: 20 }}
    >
      <View className="gap-4" pointerEvents={props.busy ? "none" : "auto"}>
        {props.children}
      </View>
    </FitSheet>
  );
}
