import type { FactorySearch } from "../factory";
import type { WorkSearch } from "../work-management";

let work: WorkSearch = {};
let factory: FactorySearch = {};

/** Notes what Work shows, less what only its own link asked for: New item, and where Close goes. */
export function rememberWorkSearch({ new: _new, back: _back, ...search }: WorkSearch) {
  work = search;
}

/**
 * Where going to Work lands: as it was left in this session, or the named project's list when
 * Work was left on another.
 */
export function lastWorkSearch(project?: string): WorkSearch {
  return project === undefined || work.project === project ? work : { project };
}

export function rememberFactorySearch(search: FactorySearch) {
  factory = search;
}

/** Where going to Factory lands: its project chip and open item as they were left this session. */
export const lastFactorySearch = () => factory;
