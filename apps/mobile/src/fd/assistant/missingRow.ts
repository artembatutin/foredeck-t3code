/**
 * Why an idea or assignment screen has no row to show. Before any overview was read, it is not
 * connected, its last read failed, or the read is still on its way; after one, the row is not listed.
 */
export function missingRowState(input: {
  readonly overviewRead: boolean;
  readonly connected: boolean;
  readonly failed: boolean;
}): "notConnected" | "failed" | "loading" | "notListed" {
  if (input.overviewRead) return "notListed";
  if (!input.connected) return "notConnected";
  return input.failed ? "failed" : "loading";
}
