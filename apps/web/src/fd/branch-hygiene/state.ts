import {
  createBranchHygieneEnvironmentAtoms,
  type DeletedBranch,
} from "@t3tools/client-runtime/fd/branch-hygiene";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../../connection/runtime";

export const branchHygieneEnvironment = createBranchHygieneEnvironmentAtoms(connectionAtomRuntime);

/** The branches this client deleted since it loaded, newest first, by `environmentId:projectId`. */
export const deletedBranchesAtom = Atom.family((project: string) =>
  Atom.make<ReadonlyArray<DeletedBranch>>([]).pipe(
    Atom.keepAlive,
    Atom.withLabel(`branch-hygiene:deleted:${project}`),
  ),
);
