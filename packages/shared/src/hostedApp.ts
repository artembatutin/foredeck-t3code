/** Its links open in the desktop and mobile apps; no website serves them. */
export const APP_LINK_ORIGIN = "t3code:/";

/** Joined as text: `new URL(path, origin)` drops the host of a custom-scheme link. */
export const appLinkUrl = (path: `/${string}`, origin = APP_LINK_ORIGIN) =>
  `${origin === APP_LINK_ORIGIN ? origin : origin.replace(/\/+$/, "")}${path}`;
