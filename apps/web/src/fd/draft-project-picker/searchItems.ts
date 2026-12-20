export const ADD_PROJECT_VALUE = "add-project";

export interface PickerItem {
  readonly value: string;
  readonly label: string;
  readonly detail: string;
}

/** Add project is kept as the last row and never matched, so a search can always reach it. */
export function searchPickerItems(
  items: readonly PickerItem[],
  search: string,
  contains: (text: string, search: string) => boolean,
): readonly PickerItem[] {
  if (search.length === 0) return items;
  const matched = items.filter(
    (item) => item.value !== ADD_PROJECT_VALUE && contains(`${item.label} ${item.detail}`, search),
  );
  const addProject = items.find((item) => item.value === ADD_PROJECT_VALUE);
  return addProject ? [...matched, addProject] : matched;
}
