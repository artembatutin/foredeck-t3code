/**
 * The repository a file panel reads from. Kept apart from multirepo, whose entry point reaches
 * Settings, so the file queries Settings itself uses do not import back into it.
 */
export { RepositoryFileAccessProvider, useRepositoryFileAccess } from "./RepositoryFileAccess";
