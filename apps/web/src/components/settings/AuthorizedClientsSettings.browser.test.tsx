import { RegistryContext } from "@effect/atom-react";
import { AUTH_SCOPE_OPTIONS } from "@t3tools/shared/authScopeOptions";
import {
  AuthFilesystemWriteScope,
  type AuthGrantScope,
  AuthOrchestrationOperateScope,
  AuthStandardClientScopes,
} from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  managedCapabilityDenial,
  type ManagedPolicySummary,
} from "@t3tools/contracts/managedPolicy";
import type * as Atom from "effect/reactivity/Atom";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { render } from "../../../test/render";
import { CreatePairingLink, PairingLinkListRow } from "./AuthorizedClientsSettings";

const localId = EnvironmentId.make("local");
const serviceId = EnvironmentId.make("service");

const state = vi.hoisted(() => ({
  primaryEnvironmentId: null as string | null,
  policiesAtom: null as unknown,
  createPairingCredential: vi.fn(),
}));

vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  usePrimaryEnvironmentId: (() => state.primaryEnvironmentId) as never,
}));
vi.mock(import("../../state/server"), async (original) => {
  const [actual, { Atom }] = await Promise.all([original(), import("effect/reactivity")]);
  const policiesAtom = Atom.make<ReadonlyMap<string, ManagedPolicySummary>>(new Map());
  state.policiesAtom = policiesAtom;
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      configValueAtom: Atom.family((environmentId: EnvironmentId) =>
        Atom.make((get) => {
          const managedPolicy = get(policiesAtom).get(environmentId);
          return managedPolicy === undefined ? undefined : { managedPolicy };
        }),
      ) as never,
    },
  };
});
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => state.createPairingCredential) as never,
}));
vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  readEnvironmentScope: (() => true) as never,
}));
const remoteClientsOff: ManagedPolicySummary = {
  organization: "Example Corp",
  lockedSettings: [],
  limits: { clients: ["desktop"] },
};

function setup(policies: ReadonlyArray<readonly [EnvironmentId, ManagedPolicySummary]>) {
  state.primaryEnvironmentId = localId;
  appAtomRegistry.set(
    state.policiesAtom as Atom.Writable<ReadonlyMap<string, ManagedPolicySummary>>,
    new Map(policies),
  );
}

const renderHeader = (environmentId: EnvironmentId) =>
  render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <CreatePairingLink
        environmentId={environmentId}
        onPairingLinkCreated={() => {}}
        delegatableScopes={[]}
      />
    </RegistryContext.Provider>,
  );

const renderStandardHeader = () =>
  render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <CreatePairingLink
        environmentId={localId}
        onPairingLinkCreated={() => {}}
        delegatableScopes={[...AuthStandardClientScopes]}
      />
    </RegistryContext.Provider>,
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

describe("CreatePairingLink", () => {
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

  it("creates the link when Enter is pressed in the client label field", async () => {
    setup([]);
    state.createPairingCredential.mockReset();
    state.createPairingCredential.mockReturnValue(new Promise(() => {}));
    await using screen = await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <CreatePairingLink
          environmentId={localId}
          onPairingLinkCreated={() => {}}
          delegatableScopes={[...AuthStandardClientScopes]}
        />
      </RegistryContext.Provider>,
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
});

describe("PairingLinkListRow", () => {
  const pairingLink = {
    id: "link-1",
    scopes: [...AuthStandardClientScopes],
    subject: "subject",
    createdAt: "2026-01-01T00:00:00.000Z",
    // Far enough out that the row never expires mid-test.
    expiresAt: "2999-01-01T00:00:00.000Z",
  };

  const row = (options: { endpointUrl: string | null; shareOpen: boolean }) => (
    <PairingLinkListRow
      environmentId={localId}
      servedByEnvironment={false}
      endpointUrl={options.endpointUrl}
      endpoints={[]}
      defaultEndpointKey={null}
      pairingLink={pairingLink}
      credential="PAIRCODE"
      defaultShareOpen={options.shareOpen}
      revokingPairingLinkId={null}
      onRevoke={() => {}}
      canRevoke
    />
  );
  const renderRow = (options: { endpointUrl: string | null; shareOpen: boolean }) =>
    render(row(options));

  it("confirms a copied pairing code on the button", async () => {
    using write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    await using screen = await renderRow({ endpointUrl: null, shareOpen: false });

    await screen.getByRole("button", { name: "Copy code" }).click();

    await expect.element(screen.getByRole("button", { name: "Copied" })).toBeVisible();
    expect(write).toHaveBeenCalledWith("PAIRCODE");
  });

  it("confirms only the button whose value was copied", async () => {
    using _write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    await using screen = await renderRow({
      endpointUrl: "http://192.168.1.5:3773",
      shareOpen: true,
    });

    await screen.getByRole("button", { name: "Copy link" }).click();

    await expect.element(screen.getByRole("button", { name: "Copied" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Copy code only" })).toBeVisible();
  });

  it("copies the link the dialog shows after a failed Copy link", async () => {
    using write = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockRejectedValue(new DOMException("Denied", "NotAllowedError"));
    using _execCommand = vi.spyOn(document, "execCommand").mockReturnValue(false);
    await using screen = await renderRow({
      endpointUrl: "http://192.168.1.5:3773",
      shareOpen: true,
    });
    await screen.getByRole("button", { name: "Copy link", exact: true }).click();

    const dialog = screen.getByRole("dialog");
    await expect.element(dialog.getByRole("heading", { name: "Pairing link" })).toBeVisible();
    const shownUrl = dialog.getByRole("textbox").element() as HTMLTextAreaElement;
    expect(shownUrl.value).toContain("192.168.1.5");
    expect(dialog.getByRole("button", { name: "Copy code" }).query()).toBeNull();

    write.mockClear();
    write.mockResolvedValue(undefined);
    await dialog.getByRole("button", { name: "Copy link" }).click();

    await expect.element(dialog.getByRole("button", { name: "Copied" })).toBeVisible();
    expect(write).toHaveBeenCalledWith(shownUrl.value);
  });

  it("copies the code from the dialog after a failed Copy code only", async () => {
    using write = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockRejectedValue(new DOMException("Denied", "NotAllowedError"));
    using _execCommand = vi.spyOn(document, "execCommand").mockReturnValue(false);
    await using screen = await renderRow({
      endpointUrl: "http://192.168.1.5:3773",
      shareOpen: true,
    });
    await screen.getByRole("button", { name: "Copy code only" }).click();

    const dialog = screen.getByRole("dialog");
    await expect.element(dialog.getByRole("heading", { name: "Pairing code" })).toBeVisible();
    write.mockClear();
    write.mockResolvedValue(undefined);
    await dialog.getByRole("button", { name: "Copy code" }).click();

    await expect.element(dialog.getByRole("button", { name: "Copied" })).toBeVisible();
    expect(write).toHaveBeenCalledWith("PAIRCODE");
  });

  it("opens the share panel once a mounted row becomes the new link and copies without the Clipboard API", async () => {
    using _write = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockRejectedValue(new DOMException("Denied", "NotAllowedError"));
    using execCommand = vi.spyOn(document, "execCommand").mockReturnValue(true);
    const options = { endpointUrl: "http://192.168.1.5:3773", shareOpen: false };
    await using screen = await renderRow(options);
    await expect.element(screen.getByRole("button", { name: "Copy link" })).not.toBeInTheDocument();

    await screen.rerender(row({ ...options, shareOpen: true }));
    await screen.getByRole("button", { name: "Copy link" }).click();

    await expect.element(screen.getByRole("button", { name: "Copied" })).toBeVisible();
    expect(execCommand).toHaveBeenCalledWith("copy");
  });
});
