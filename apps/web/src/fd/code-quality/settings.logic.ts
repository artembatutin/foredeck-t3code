/** The note the Connection row shows about what this session may do with the connection. */
export function connectionNote(input: { readonly canSave: boolean }): "view-only" | null {
  return input.canSave ? null : "view-only";
}
