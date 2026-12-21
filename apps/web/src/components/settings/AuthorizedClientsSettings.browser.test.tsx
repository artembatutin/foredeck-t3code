import { AUTH_SCOPE_OPTIONS } from "@t3tools/shared/authScopeOptions";
import {
  AuthFilesystemWriteScope,
  AuthOrchestrationOperateScope,
  AuthStandardClientScopes,
  type AuthGrantScope,
  EnvironmentId,
  managedCapabilityDenial,
  type ManagedPolicySummary,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import type { ServerClientSessionRecord, ServerPairingLinkRecord } from "~/environments/primary";
import { AuthorizedClientsHeaderAction, PairingClientsList } from "./AuthorizedClientsSettings";

const localId = EnvironmentId.make("local");
const serviceId = EnvironmentId.make("service");

const state = vi.hoisted(() => ({
  primaryEnvironmentId: null as string | null,
  policies: new Map<string, unknown>(),
  createPairingCredential: vi.fn(),
}));
const dialogs = vi.hoisted(() => ({ confirm: vi.fn() }));

vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  usePrimaryEnvironmentId: (() => state.primaryEnvironmentId) as never,
}));
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useServerConfigs: (() =>
    new Map(
      [...state.policies].map(([environmentId, managedPolicy]) => [
        environmentId,
        { managedPolicy },
      ]),
    )) as never,
}));
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => state.createPairingCredential) as never,
}));
vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  readEnvironmentScope: (() => true) as never,
}));
vi.mock(import("../../localApi"), async (original) => ({
  ...(await original()),
  ensureLocalApi: () => ({ dialogs }) as never,
}));

const remoteClientsOff: ManagedPolicySummary = {
  organization: "Example Corp",
  lockedSettings: [],
  limits: { clients: ["desktop"] },
};

function setup(policies: ReadonlyArray<readonly [EnvironmentId, ManagedPolicySummary]>) {
  state.primaryEnvironmentId = localId;
  state.policies = new Map(policies);
}

const renderHeader = (environmentId: EnvironmentId) =>
  render(
    <AuthorizedClientsHeaderAction
      environmentId={environmentId}
      onPairingLinkCreated={() => {}}
      clientSessions={null}
      isRevokingOtherClients={false}
      onRevokeOtherClients={() => {}}
      delegatableScopes={[]}
    />,
  );

const renderStandardHeader = () =>
  render(
    <AuthorizedClientsHeaderAction
      environmentId={localId}
      onPairingLinkCreated={() => {}}
      clientSessions={null}
      isRevokingOtherClients={false}
      onRevokeOtherClients={() => {}}
      delegatableScopes={[...AuthStandardClientScopes]}
    />,
  );

// The scope checkboxes are spans inside their label, so they carry no accessible name;
// find one by its place among the standard scopes the dialog lists.
const scopeCheckbox = (scope: AuthGrantScope) =>
  page
    .getByRole("dialog")
    .getByRole("checkbox")
    .nth(
      AUTH_SCOPE_OPTIONS.filter((option) =>
        AuthStandardClientScopes.includes(option.scope),
      ).findIndex((option) => option.scope === scope),
    );

describe("AuthorizedClientsHeaderAction", () => {
  const denial = managedCapabilityDenial(remoteClientsOff, "remoteClients")!;

  it("offers a pairing link", async () => {
    setup([]);
    await using screen = await renderHeader(localId);

    await expect.element(screen.getByRole("button", { name: "Create link" })).toBeEnabled();
  });

  it("follows the selected service's policy, not the primary's", async () => {
    setup([[serviceId, remoteClientsOff]]);
    await using screen = await renderHeader(serviceId);

    await expect.element(screen.getByRole("group", { name: denial })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Create link" })).toBeDisabled();
  });

  it("leaves pairing open on an unmanaged service when the primary is managed", async () => {
    setup([[localId, remoteClientsOff]]);
    await using screen = await renderHeader(serviceId);

    await expect.element(screen.getByRole("button", { name: "Create link" })).toBeEnabled();
    expect(screen.getByRole("group", { name: denial }).query()).toBeNull();
  });

  it("creates the link when Enter is pressed in the client label field", async () => {
    setup([]);
    state.createPairingCredential.mockReset();
    state.createPairingCredential.mockReturnValue(new Promise(() => {}));
    await using screen = await render(
      <AuthorizedClientsHeaderAction
        environmentId={localId}
        onPairingLinkCreated={() => {}}
        clientSessions={null}
        isRevokingOtherClients={false}
        onRevokeOtherClients={() => {}}
        delegatableScopes={[...AuthStandardClientScopes]}
      />,
    );
    await screen.getByRole("button", { name: "Create link" }).click();
    const label = screen.getByPlaceholder("e.g. Living room iPad");
    await expect.element(label).toHaveFocus();
    await userEvent.keyboard("iPad{Enter}");

    await vi.waitFor(() => expect(state.createPairingCredential).toHaveBeenCalledTimes(1));
    expect(state.createPairingCredential).toHaveBeenCalledWith(
      expect.objectContaining({ input: expect.objectContaining({ label: "iPad" }) }),
    );
  });

  it("forgets the typed label when Cancel closes the dialog", async () => {
    setup([]);
    await using screen = await renderStandardHeader();
    await screen.getByRole("button", { name: "Create link" }).click();
    await userEvent.keyboard("Kitchen tablet");
    await expect
      .element(screen.getByPlaceholder("e.g. Living room iPad"))
      .toHaveValue("Kitchen tablet");

    await screen.getByRole("button", { name: "Cancel" }).click();
    await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Create link" }).click();

    await expect.element(screen.getByPlaceholder("e.g. Living room iPad")).toHaveValue("");
  });

  it("restores the standard permissions when Cancel closes the dialog", async () => {
    setup([]);
    await using screen = await renderStandardHeader();
    await screen.getByRole("button", { name: "Create link" }).click();
    await screen.getByRole("button", { name: "Read only" }).click();
    await expect.element(scopeCheckbox(AuthOrchestrationOperateScope)).not.toBeChecked();

    await screen.getByRole("button", { name: "Cancel" }).click();
    await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Create link" }).click();

    await expect.element(scopeCheckbox(AuthOrchestrationOperateScope)).toBeChecked();
    await expect.element(scopeCheckbox(AuthFilesystemWriteScope)).toBeChecked();
  });

  describe("Revoke others", () => {
    const session = (current: boolean) =>
      ({ sessionId: current ? "this" : "phone", current }) as unknown as ServerClientSessionRecord;

    const renderWithOtherClient = (onRevokeOtherClients: () => void) =>
      render(
        <AuthorizedClientsHeaderAction
          environmentId={localId}
          onPairingLinkCreated={() => {}}
          clientSessions={[session(true), session(false)]}
          isRevokingOtherClients={false}
          onRevokeOtherClients={onRevokeOtherClients}
          delegatableScopes={[...AuthStandardClientScopes]}
        />,
      );

    it("revokes nothing when the confirmation is declined", async () => {
      setup([]);
      dialogs.confirm.mockReset().mockResolvedValue(false);
      const onRevokeOtherClients = vi.fn();
      await using screen = await renderWithOtherClient(onRevokeOtherClients);

      await screen.getByRole("button", { name: "Revoke others" }).click();

      await vi.waitFor(() => expect(dialogs.confirm).toHaveBeenCalledTimes(1));
      await dialogs.confirm.mock.results[0]!.value;
      expect(onRevokeOtherClients).not.toHaveBeenCalled();
    });

    it("revokes once after confirming a question that names the one other client", async () => {
      setup([]);
      dialogs.confirm.mockReset().mockResolvedValue(true);
      const onRevokeOtherClients = vi.fn();
      await using screen = await renderWithOtherClient(onRevokeOtherClients);

      await screen.getByRole("button", { name: "Revoke others" }).click();

      await vi.waitFor(() => expect(onRevokeOtherClients).toHaveBeenCalledTimes(1));
      expect(dialogs.confirm).toHaveBeenCalledTimes(1);
      expect(dialogs.confirm).toHaveBeenCalledWith(
        "Revoke 1 other client? It will need a new pairing link before reconnecting.",
        { variant: "destructive" },
      );
    });
  });
});

describe("PairingClientsList", () => {
  const renderEmptyList = (isListRead: boolean) =>
    render(
      <PairingClientsList
        servedByEnvironment
        endpointUrl={null}
        endpoints={[]}
        defaultEndpointKey={null}
        isLoading={false}
        isListRead={isListRead}
        pairingLinks={[]}
        createdPairingCredentials={new Map()}
        sharedPairingLinkId={null}
        clientSessions={[]}
        revokingPairingLinkId={null}
        revokingClientSessionId={null}
        onRevokePairingLink={() => {}}
        onRevokeClientSession={() => {}}
        canRevoke
      />,
    );

  it("does not say there are none when the list was not read", async () => {
    await using screen = await renderEmptyList(false);

    expect(screen.getByText("No pairing links or client sessions.").query()).toBeNull();
  });

  it("says there are none when the list was read empty", async () => {
    await using screen = await renderEmptyList(true);

    await expect.element(screen.getByText("No pairing links or client sessions.")).toBeVisible();
  });
});

describe("pairing value reveal after a failed copy", () => {
  const credential = "PAIRCODE123";
  const pairingLink = {
    id: "link-1",
    scopes: [],
    subject: "pairing",
    createdAt: "2026-01-01T00:00:00.000Z",
    expiresAt: "2999-01-01T00:00:00.000Z",
  } as unknown as ServerPairingLinkRecord;

  const renderUnexpiredLink = () =>
    render(
      <PairingClientsList
        servedByEnvironment={false}
        endpointUrl="http://192.168.1.20:3773"
        endpoints={[]}
        defaultEndpointKey={null}
        isLoading={false}
        isListRead
        pairingLinks={[pairingLink]}
        createdPairingCredentials={new Map([[pairingLink.id, credential]])}
        sharedPairingLinkId={null}
        clientSessions={[]}
        revokingPairingLinkId={null}
        revokingClientSessionId={null}
        onRevokePairingLink={() => {}}
        onRevokeClientSession={() => {}}
        canRevoke
      />,
    );

  const rejectClipboardWrites = () =>
    vi
      .spyOn(navigator.clipboard, "writeText")
      .mockRejectedValue(new Error("Clipboard write denied"));

  it("copies the link the dialog shows after a failed Copy link", async () => {
    const writeText = rejectClipboardWrites();
    try {
      await using screen = await renderUnexpiredLink();
      await screen.getByRole("button", { name: "Share" }).click();
      await screen.getByRole("button", { name: "Copy link", exact: true }).click();

      const dialog = screen.getByRole("dialog");
      await expect.element(dialog.getByRole("heading", { name: "Pairing link" })).toBeVisible();
      const shownUrl = dialog.getByRole("textbox").element() as HTMLTextAreaElement;
      expect(shownUrl.value).toContain(credential);
      expect(shownUrl.value).not.toBe(credential);
      expect(dialog.getByRole("button", { name: "Copy code" }).query()).toBeNull();

      writeText.mockClear();
      await dialog.getByRole("button", { name: "Copy link" }).click();

      await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
      expect(writeText).toHaveBeenCalledWith(shownUrl.value);
    } finally {
      writeText.mockRestore();
    }
  });

  it("still copies the code after a failed Copy code only", async () => {
    const writeText = rejectClipboardWrites();
    try {
      await using screen = await renderUnexpiredLink();
      await screen.getByRole("button", { name: "Share" }).click();
      await screen.getByRole("button", { name: "Copy code only" }).click();

      const dialog = screen.getByRole("dialog");
      await expect.element(dialog.getByRole("heading", { name: "Pairing code" })).toBeVisible();
      expect(dialog.getByRole("button", { name: "Copy link" }).query()).toBeNull();

      writeText.mockClear();
      await dialog.getByRole("button", { name: "Copy code" }).click();

      await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
      expect(writeText).toHaveBeenCalledWith(credential);
    } finally {
      writeText.mockRestore();
    }
  });
});
