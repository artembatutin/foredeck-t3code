export function projectScriptEditorErrorText(
  canEditActions: boolean,
  validationError: string | null,
  cannotEditText: string,
): string | null {
  if (validationError) return validationError;
  return canEditActions ? null : cannotEditText;
}
