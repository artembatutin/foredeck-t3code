/**
 * Foredeck asks neither upstream's release feeds nor npm about updates, and downloads no t3
 * release: it is updated by reinstalling from its own repository.
 */
export const FOREDECK_UPDATES_MESSAGE =
  "Foredeck does not check for or download updates. Update it by reinstalling from its own repository.";

/** Completes "… failed while getting t3 <version>: ", so it has no capital or final period. */
export const FOREDECK_RUNTIME_DOWNLOAD_REFUSAL =
  "Foredeck downloads no t3 release; update it by reinstalling from its own repository";
