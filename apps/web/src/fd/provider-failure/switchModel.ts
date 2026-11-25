/**
 * Whether the provider banner offers Switch model. The action opens the composer's model picker,
 * so it needs a mounted composer, and it goes once the composer already holds another provider.
 */
export function offersModelSwitch(input: {
  readonly composerMounted: boolean;
  readonly pickerLocked: boolean;
  readonly chosenInstanceId: string | null;
  readonly failingInstanceId: string | null;
}): boolean {
  return (
    input.composerMounted &&
    !input.pickerLocked &&
    (input.chosenInstanceId === null || input.chosenInstanceId === input.failingInstanceId)
  );
}
