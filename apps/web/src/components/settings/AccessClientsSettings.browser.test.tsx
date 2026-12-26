import { RegistryContext } from "@effect/atom-react";
import type { AccessEnvironment } from "@t3tools/client-runtime/access-matrix";
import { environmentAccessLists } from "@t3tools/client-runtime/environment-access";
import type { AuthClientSession } from "@t3tools/contracts/auth";
import { AuthSessionId, EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { AccessClientsSettings } from "./AccessClientsSettings";
import { accessEnvironmentsAtom } from "./accessEnvironments";

const at = DateTime.makeUnsafe("2026-12-01T00:00:00Z");

const session = (id: string, current: boolean): AuthClientSession => ({
  sessionId: AuthSessionId.make(id),
  subject: "client",
  scopes: [],
  method: "bearer-access-token",
  client: { label: `${id} browser`, deviceType: "desktop" },
  issuedAt: at,
  expiresAt: at,
  lastConnectedAt: at,
  connected: false,
  current,
});

const environment = (overrides: Partial<AccessEnvironment>): AccessEnvironment => ({
  environmentId: EnvironmentId.make("laptop"),
  label: "Laptop",
  machine: "laptop",
  online: true,
  read: "ready",
  failure: null,
  retrying: false,
  canWrite: true,
  canCreateLink: true,
  scopes: [],
  lists: environmentAccessLists({ pairingLinks: [], clientSessions: [] }),
  ...overrides,
});

const renderClients = (reported: AccessEnvironment) => {
  const registry = AtomRegistry.make({ initialValues: [[accessEnvironmentsAtom, [reported]]] });
  return render(
    <RegistryContext.Provider value={registry}>
      <AccessClientsSettings environmentId={null} onCreateLink={() => {}} />
    </RegistryContext.Provider>,
  );
};

describe("AccessClientsSettings", () => {
  it("does not say there are no clients when the list was not read", async () => {
    await using screen = await renderClients(
      environment({ read: "failed", failure: { error: new Error("unreachable") }, lists: null }),
    );

    await expect.element(screen.getByText("Couldn't check who has access")).toBeVisible();
    expect(screen.getByText("No authorized clients.").query()).toBeNull();
  });

  it("says there are no clients when the list was read empty", async () => {
    await using screen = await renderClients(environment({}));

    await expect.element(screen.getByText("No authorized clients.")).toBeVisible();
  });

  describe("Sign out all other clients", () => {
    const withOtherClient = environment({
      lists: environmentAccessLists({
        pairingLinks: [],
        clientSessions: [session("this", true), session("phone", false)],
      }),
    });

    it("signs nobody out when the confirmation is cancelled", async () => {
      await using screen = await renderClients(withOtherClient);

      await screen.getByRole("button", { name: "Sign out all other clients" }).click();
      const question = screen.getByRole("alertdialog");
      await expect
        .element(question.getByRole("heading"))
        .toHaveTextContent("Sign out all other clients on Laptop?");
      await question.getByRole("button", { name: "Cancel" }).click();

      await expect.element(question).not.toBeInTheDocument();
    });

    it("stays open to try again when the confirmed sign-out could not reach the environment", async () => {
      await using screen = await renderClients(withOtherClient);

      await screen.getByRole("button", { name: "Sign out all other clients" }).click();
      const question = screen.getByRole("alertdialog");
      await question.getByRole("button", { name: "Sign out all other clients" }).click();

      await expect
        .element(question.getByRole("heading"))
        .toHaveTextContent("Could not revoke other clients");
      await expect.element(question.getByText("Laptop isn't connected.")).toBeVisible();
      await expect.element(question.getByRole("button", { name: "Try again" })).toBeEnabled();
    });
  });
});
