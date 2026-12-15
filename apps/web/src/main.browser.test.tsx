import { expect, it, vi } from "vite-plus/test";

vi.mock("./appInit", () => ({
  startAppServices: () => ({ load: () => Promise.resolve() }),
}));
vi.mock("./AppRoot", () => ({
  AppRoot: () => <p>Foredeck app</p>,
}));

// A development key decodes to this frontend API host, the shape every T3 Connect build carries.
const clerkHost = "clerk.foredeck-startup-test.invalid";

/** The page's root element, built with Clerk and relay values as a T3 Connect build carries them. */
function connectBuildRoot(): HTMLElement & Disposable {
  vi.stubEnv("VITE_CLERK_PUBLISHABLE_KEY", `pk_test_${btoa(`${clerkHost}$`)}`);
  vi.stubEnv("VITE_CLERK_JWT_TEMPLATE", "t3-relay");
  vi.stubEnv("VITE_T3CODE_RELAY_URL", "https://relay.foredeck-startup-test.invalid");
  const root = document.createElement("div");
  root.id = "root";
  document.body.append(root);
  return Object.assign(root, {
    [Symbol.dispose]: () => {
      root.remove();
      vi.unstubAllEnvs();
    },
  });
}

it("starts the app with Clerk and relay values built in without loading anything from Clerk", async () => {
  using root = connectBuildRoot();
  // The test runner's own module loads fill the default 250-entry buffer before the app starts.
  performance.clearResourceTimings();
  performance.setResourceTimingBufferSize(10_000);

  const { startup } = await import("./main");
  await startup;

  await expect.poll(() => root.textContent).toBe("Foredeck app");
  const clerkRequests = performance
    .getEntriesByType("resource")
    .map((entry) => entry.name)
    .filter((url) => /clerk/i.test(url));
  expect(clerkRequests).toEqual([]);
  expect(document.querySelector(`script[src*="${clerkHost}"]`)).toBeNull();
});
