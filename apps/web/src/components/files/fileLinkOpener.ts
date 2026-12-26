import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { createContext } from "react";

import { openRepositoryFile } from "../../fd/multirepo";

type FileLinkOpener = (
  threadRef: ScopedThreadRef,
  relativePath: string,
  line: number | undefined,
) => void;

/** The side panel, unless the surface hosts the file dialog: a link elsewhere would open nothing. */
export const FileLinkOpenerContext = createContext<FileLinkOpener>(
  (threadRef, relativePath, line) => openRepositoryFile(threadRef, relativePath, line),
);
