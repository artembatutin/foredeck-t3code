import { factoryNeedsOwner } from "@t3tools/client-runtime/fd/factory";

import { readLocalApi } from "../../localApi";

/**
 * Asks before a manual Deliver of an item waiting on its owner, as Factory never starts one by
 * itself; resolves true when the delivery may go ahead.
 */
export const confirmFactoryDeliver = async (
  item: { readonly labels?: ReadonlyArray<string> | undefined },
  question: string,
): Promise<boolean> =>
  !factoryNeedsOwner(item) || ((await readLocalApi()?.dialogs.confirm(question)) ?? false);
