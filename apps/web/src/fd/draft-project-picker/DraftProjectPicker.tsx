import { useAtomValue } from "@effect/atom-react";
import { resolveEnvironmentMachineKind } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import {
  CheckIcon,
  ChevronDownIcon,
  FolderIcon,
  FolderPlusIcon,
  MessageSquareDashedIcon,
} from "lucide-react";
import { Fragment, useRef, useState } from "react";

import { ComposerControl } from "~/components/chat/ComposerControl";
import { ProjectEnvironmentBadge } from "~/components/ProjectEnvironmentBadge";
import { ProjectFavicon } from "~/components/ProjectFavicon";
import { isProjectPinShortcut, ProjectPinButton } from "~/components/ProjectPinButton";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
  useComboboxFilter,
} from "~/components/ui/combobox";
import { Kbd } from "~/components/ui/kbd";
import { MiddleTruncate } from "~/components/ui/middle-truncate";
import { useOrderWhileOpen } from "~/hooks/useOrderWhileOpen";
import { useProjectPin } from "~/hooks/useProjectGroupUpdate";
import { shortcutLabelForCommand } from "~/keybindings";
import {
  projectGroupsSpanEnvironments,
  type SidebarProjectPickerEntry,
} from "~/sidebarProjectGrouping";
import { useEnvironments, usePrimaryEnvironmentId } from "~/state/environments";
import { primaryServerKeybindingsAtom } from "~/state/server";

import { useDraftProjectPickerRequest } from "./openRequest";

const NO_PROJECT_VALUE = "no-project";
const ADD_PROJECT_VALUE = "add-project";

interface PickerItem {
  readonly value: string;
  readonly label: string;
  readonly detail: string;
}

export interface DraftProjectPickerProps {
  /** Projects a thread can start in, in display order. */
  readonly entries: ReadonlyArray<SidebarProjectPickerEntry>;
  readonly activeProjectKey: string | null;
  /** Whether a thread can start without a project, and whether this draft does. */
  readonly noProject: "selected" | "available" | "unavailable";
  readonly onSelectProject: (entry: SidebarProjectPickerEntry) => void;
  readonly onSelectNoProject: () => void;
  readonly onAddProject: () => void;
}

function composerEditor(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-testid="composer-editor"]');
}

export function DraftProjectPicker({
  entries,
  activeProjectKey,
  noProject,
  onSelectProject,
  onSelectNoProject,
  onAddProject,
}: DraftProjectPickerProps) {
  const gt = useGT();
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const { canPinProjectGroup, toggleProjectGroupPin } = useProjectPin();
  const filter = useComboboxFilter();
  const requested = useDraftProjectPickerRequest((state) => state.requested);
  const setRequested = useDraftProjectPickerRequest((state) => state.setRequested);
  const [localOpen, setLocalOpen] = useState(false);
  const [query, setQuery] = useState("");
  const highlightedValueRef = useRef<string | null>(null);
  const pickedRef = useRef(false);
  const open = localOpen || requested;

  const entryByKey = new Map(entries.map((entry) => [entry.group.projectKey, entry] as const));
  const showEnvironments = projectGroupsSpanEnvironments(entries.map((entry) => entry.group));
  const machineByEnvironmentId = new Map(
    environments.map(
      (environment) =>
        [
          environment.environmentId,
          resolveEnvironmentMachineKind(environment.serverConfig),
        ] as const,
    ),
  );

  // Pinning from a row keeps rows in place while the picker is open.
  const items: readonly PickerItem[] = useOrderWhileOpen(
    [
      ...(noProject === "unavailable"
        ? []
        : [
            {
              value: NO_PROJECT_VALUE,
              label: gt("No project"),
              detail: gt("Chat without a workspace"),
            },
          ]),
      ...entries.map(({ group, targetProject }) => ({
        value: group.projectKey,
        label: group.displayName,
        detail: targetProject.workspaceRoot,
      })),
      { value: ADD_PROJECT_VALUE, label: gt("Add project"), detail: "" },
    ],
    (item) => item.value,
    open,
  );
  const search = query.trim();
  const filteredItems =
    search.length === 0
      ? items
      : items.filter(
          (item) =>
            item.value !== ADD_PROJECT_VALUE &&
            filter.contains(item, search, (candidate) => `${candidate.label} ${candidate.detail}`),
        );
  const selectedValue = noProject === "selected" ? NO_PROJECT_VALUE : activeProjectKey;
  const selectedItem = items.find((item) => item.value === selectedValue) ?? null;
  const selectedEntry = activeProjectKey === null ? undefined : entryByKey.get(activeProjectKey);
  const firstProjectValue = entries[0]?.group.projectKey;
  const pinShortcutLabel = shortcutLabelForCommand(keybindings, "thread.pin");
  const noProjectShortcutLabel = shortcutLabelForCommand(keybindings, "chat.newWithoutProject");

  return (
    <Combobox
      items={items}
      filteredItems={filteredItems}
      autoHighlight
      itemToStringLabel={(item) => item.label}
      isItemEqualToValue={(a, b) => a.value === b.value}
      open={open}
      onItemHighlighted={(item) => {
        highlightedValueRef.current = item?.value ?? null;
      }}
      onOpenChange={(nextOpen) => {
        if (nextOpen) pickedRef.current = false;
        setLocalOpen(nextOpen);
        setRequested(false);
        setQuery("");
      }}
      value={selectedItem}
      onValueChange={(item) => {
        if (!item) return;
        pickedRef.current = true;
        setLocalOpen(false);
        setRequested(false);
        if (item.value === ADD_PROJECT_VALUE) {
          onAddProject();
          return;
        }
        if (item.value === selectedValue) return;
        if (item.value === NO_PROJECT_VALUE) {
          onSelectNoProject();
          return;
        }
        const entry = entryByKey.get(item.value);
        if (entry) onSelectProject(entry);
      }}
    >
      <ComboboxTrigger
        render={<ComposerControl />}
        aria-label={
          selectedItem
            ? gt("Project: {project}", { project: selectedItem.label })
            : gt("Project: none chosen")
        }
        data-draft-project-trigger=""
        className="min-w-0 max-w-full shrink"
      >
        {selectedEntry ? (
          <ProjectFavicon project={selectedEntry.group} className="size-4 shrink-0" />
        ) : noProject === "selected" ? (
          <MessageSquareDashedIcon />
        ) : (
          <FolderIcon />
        )}
        <span data-composer-control-label className="min-w-0 max-w-28 truncate sm:max-w-48">
          {selectedItem?.label ?? gt("Choose project")}
        </span>
        <ChevronDownIcon data-composer-control-chevron className="size-3.5 opacity-60" />
      </ComboboxTrigger>
      <ComboboxPopup
        align="start"
        className="w-96 overflow-hidden"
        // After a pick the next thing to do is type; a dismissal goes back to the trigger.
        finalFocus={() => (pickedRef.current ? composerEditor() : true)}
      >
        <ComboboxSearchInput
          aria-label={gt("Search projects")}
          placeholder={gt("Search projects...")}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            const highlighted = highlightedValueRef.current;
            const group = highlighted ? entryByKey.get(highlighted)?.group : undefined;
            if (!group || !canPinProjectGroup(group) || !isProjectPinShortcut(event, keybindings)) {
              return;
            }
            event.preventDefault();
            event.stopPropagation();
            toggleProjectGroupPin(group);
          }}
        />
        <ComboboxEmpty>
          <T>No matching projects.</T>
        </ComboboxEmpty>
        <ComboboxList>
          {(item: PickerItem) => {
            const entry = entryByKey.get(item.value);
            const selected = item.value === selectedValue;
            const sectioned = search.length === 0;
            return (
              <Fragment key={item.value}>
                {sectioned && item.value === ADD_PROJECT_VALUE ? (
                  <div role="presentation" className="-mx-1 my-1 h-px bg-border/60" />
                ) : null}
                {sectioned && item.value === firstProjectValue && noProject !== "unavailable" ? (
                  <div
                    role="presentation"
                    className="px-2 pt-2 pb-1 font-medium text-muted-foreground/70 text-xs"
                  >
                    <T>Projects</T>
                  </div>
                ) : null}
                <ComboboxItem hideIndicator selectedFill={false} value={item}>
                  {item.value === ADD_PROJECT_VALUE ? (
                    <FolderPlusIcon className="size-4 shrink-0" />
                  ) : item.value === NO_PROJECT_VALUE ? (
                    <MessageSquareDashedIcon className="size-4 shrink-0" />
                  ) : entry ? (
                    <ProjectFavicon project={entry.group} className="size-4 shrink-0" />
                  ) : null}
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="truncate text-sm">{item.label}</span>
                    {item.detail.length === 0 ? null : entry ? (
                      <span className="flex min-w-0 text-muted-foreground/70 text-xs">
                        <MiddleTruncate value={item.detail} />
                      </span>
                    ) : (
                      <span className="truncate text-muted-foreground/70 text-xs">
                        {item.detail}
                      </span>
                    )}
                  </span>
                  {entry && showEnvironments ? (
                    <ProjectEnvironmentBadge
                      group={entry.group}
                      primaryEnvironmentId={primaryEnvironmentId}
                      machineByEnvironmentId={machineByEnvironmentId}
                    />
                  ) : null}
                  {entry && canPinProjectGroup(entry.group) ? (
                    <ProjectPinButton
                      name={entry.group.displayName}
                      pinned={entry.group.pinned}
                      shortcutLabel={pinShortcutLabel}
                      onToggle={() => toggleProjectGroupPin(entry.group)}
                    />
                  ) : null}
                  {item.value === NO_PROJECT_VALUE && noProjectShortcutLabel ? (
                    <Kbd className="pointer-coarse:hidden">{noProjectShortcutLabel}</Kbd>
                  ) : null}
                  {selected ? (
                    <CheckIcon aria-hidden="true" className="size-4 shrink-0 text-foreground!" />
                  ) : null}
                </ComboboxItem>
              </Fragment>
            );
          }}
        </ComboboxList>
        <div className="flex shrink-0 items-center gap-3 border-border/60 border-t px-3 py-1.5 text-muted-foreground/70 text-xs pointer-coarse:hidden">
          <span className="flex items-center gap-1">
            <Kbd>↑</Kbd>
            <Kbd>↓</Kbd>
            <T context="verb, key hint for moving through the list">Navigate</T>
          </span>
          <span className="flex items-center gap-1">
            <Kbd>↵</Kbd>
            <T context="verb, key hint for choosing the highlighted project">Select</T>
          </span>
          {pinShortcutLabel ? (
            <span className="flex items-center gap-1">
              <Kbd>{pinShortcutLabel}</Kbd>
              <T context="verb, key hint for pinning a project">Pin</T>
            </span>
          ) : null}
        </div>
      </ComboboxPopup>
    </Combobox>
  );
}
