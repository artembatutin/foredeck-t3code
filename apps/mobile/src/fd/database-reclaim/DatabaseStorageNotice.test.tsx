import {
  DatabaseReclaimError,
  type DatabaseStorageStatus,
  EnvironmentId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { RegistryContext } from "@effect/atom-react";
import { AsyncResult, AtomRegistry } from "effect/reactivity";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

type AlertButton = { readonly text: string; readonly onPress?: () => void };

const mocks = vi.hoisted(() => ({
  alert: vi.fn<(title: string, message?: string, buttons?: AlertButton[]) => void>(),
  reclaim: vi.fn(),
  savePreferences: vi.fn(),
  copy: vi.fn(),
  denied: new Set<string>(),
}));

vi.mock("react-native", () => ({ Alert: { alert: mocks.alert } }));
vi.mock("../../components/ui/ListActionRow", () => ({
  ListActionRow: (props: {
    label: string;
    description?: string;
    detail?: string;
    loading?: boolean;
    onPress: () => void;
  }) => (
    <button
      aria-label={props.label}
      aria-busy={props.loading === true}
      disabled={props.loading === true}
      data-description={props.description}
      data-detail={props.detail}
      onClick={props.onPress}
    >
      {props.label}
    </button>
  ),
}));
vi.mock("../../features/settings/components/SettingsSection", () => ({
  SettingsSection: (props: { title: string; footer?: string; children?: ReactNode }) => (
    <section aria-label={props.title}>
      {props.children}
      <footer>{props.footer}</footer>
    </section>
  ),
}));
vi.mock("../../lib/copyTextWithHaptic", () => ({ copyTextWithHaptic: mocks.copy }));
vi.mock("../../state/preferences", async () => {
  const { Atom, AsyncResult } = await import("effect/reactivity");
  return {
    mobilePreferencesAtom: Atom.make(AsyncResult.success({})),
    saveMobilePreferences: "save-preferences",
  };
});
vi.mock("../../state/server", async () => {
  const { Atom } = await import("effect/reactivity");
  const recommendations = Atom.make<ReadonlyArray<unknown>>([]);
  const permission = Atom.family((environmentId: string) =>
    Atom.make(() => !mocks.denied.has(environmentId)),
  );
  return {
    recommendationsAtom: recommendations,
    serverEnvironment: {
      databaseCompactionRecommendations: () => recommendations,
      reclaimDatabaseSpace: { permissionAtom: permission },
    },
  };
});
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: unknown) =>
    command === "save-preferences" ? mocks.savePreferences : mocks.reclaim,
}));
vi.mock("gt-react-native", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react-native")>();
  // The testing entry renders the English source with no provider and no React.
  const sourceGT = await gt.getGT();
  return { ...gt, useGT: () => sourceGT };
});

import { DatabaseStorageNotice } from "../../features/settings/components/DatabaseStorageNotice";
// @ts-expect-error The mock above adds the atom the test writes the recommendations to.
import { recommendationsAtom } from "../../state/server";

const GiB = 1024 ** 3;
const RUN_FOOTER = "Run the command on each machine to reclaim it.";

const status = (overrides: Partial<DatabaseStorageStatus> = {}): DatabaseStorageStatus => ({
  databaseBytes: 7 * GiB,
  reclaimableBytes: 2 * GiB,
  incrementalVacuumEnabled: true,
  compactCommand: "t3 doctor --base-dir /home/me/.t3",
  ...overrides,
});

let root: Root;
let container: HTMLDivElement;
let registry: AtomRegistry.AtomRegistry;
const machine = EnvironmentId.make("studio-mac");

const render = async (statusFor: DatabaseStorageStatus, label = "Studio Mac") => {
  registry.set(recommendationsAtom, [{ environmentId: machine, status: statusFor }]);
  await act(async () => {
    root.render(
      <RegistryContext value={registry}>
        <DatabaseStorageNotice targets={[{ environmentId: machine, label } as never]} />
      </RegistryContext>,
    );
  });
};

const reclaimRow = () => container.querySelector<HTMLButtonElement>('[aria-label^="Reclaim on"]');
const copyRow = () =>
  container.querySelector<HTMLButtonElement>(`[data-description="${status().compactCommand}"]`);
const footer = () => container.querySelector("footer")?.textContent ?? "";
const press = async (element: HTMLElement) => {
  await act(async () => element.click());
};
const lastAlertButton = (text: string) =>
  mocks.alert.mock.calls.at(-1)?.[2]?.find((button) => button.text === text);

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  registry = AtomRegistry.make();
  mocks.alert.mockReset();
  mocks.reclaim.mockReset();
  mocks.copy.mockReset();
  mocks.denied.clear();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("DatabaseStorageNotice on the phone", () => {
  it("offers Reclaim instead of the command, and asks before calling it once", async () => {
    mocks.reclaim.mockResolvedValue(AsyncResult.success(undefined));
    await render(status({ canReclaim: true }));

    const row = reclaimRow();
    expect(row?.getAttribute("aria-label")).toBe("Reclaim on Studio Mac");
    expect(row?.dataset.detail).toBe("2.0 GiB");
    expect(copyRow()).toBeNull();
    expect(footer()).not.toContain(RUN_FOOTER);

    await press(row!);
    expect(mocks.reclaim).not.toHaveBeenCalled();
    const [title, message] = mocks.alert.mock.calls[0]!;
    expect(title).toBe("Reclaim 2.0 GiB on Studio Mac?");
    // 5 GiB stays live, which databaseReclaimMinutes puts at 3 minutes.
    expect(message).toContain("The server on Studio Mac stops");
    expect(message).toContain("offline for about 3 min");
    expect(message).toContain("Running agents stop");

    await act(async () => lastAlertButton("Cancel")?.onPress?.());
    expect(mocks.reclaim).not.toHaveBeenCalled();

    await act(async () => lastAlertButton("Restart and reclaim")?.onPress?.());
    expect(mocks.reclaim).toHaveBeenCalledTimes(1);
    expect(mocks.reclaim).toHaveBeenCalledWith({ environmentId: machine, input: {} });
    expect(reclaimRow()?.disabled).toBe(true);
    expect(reclaimRow()?.getAttribute("aria-busy")).toBe("true");

    // The restart ends when the status reports a failure; the row can then be pressed again.
    await render(status({ canReclaim: true, reclaimFailure: "Disk full." }));
    expect(reclaimRow()?.disabled).toBe(false);
  });

  it("stays busy while the request runs", async () => {
    let settle: (value: unknown) => void = () => {};
    mocks.reclaim.mockReturnValue(new Promise((resolve) => (settle = resolve)));
    await render(status({ canReclaim: true, reclaimFailure: "Earlier failure." }));

    await press(reclaimRow()!);
    await act(async () => lastAlertButton("Restart and reclaim")?.onPress?.());
    expect(reclaimRow()?.disabled).toBe(true);

    await act(async () => settle(AsyncResult.success(undefined)));
  });

  it("shows the error's message when the request fails, and can be pressed again", async () => {
    mocks.reclaim.mockResolvedValue(
      AsyncResult.failure(
        Cause.fail(new DatabaseReclaimError({ reason: "Reclaiming needs 5.0 GiB of free disk." })),
      ),
    );
    await render(status({ canReclaim: true }));

    await press(reclaimRow()!);
    await act(async () => lastAlertButton("Restart and reclaim")?.onPress?.());

    const [title, message] = mocks.alert.mock.calls.at(-1)!;
    expect(title).toBe("Could not reclaim space on Studio Mac");
    expect(message).toBe("Reclaiming needs 5.0 GiB of free disk.");
    expect(reclaimRow()?.disabled).toBe(false);
  });

  it("names the reason the last attempt failed", async () => {
    await render(status({ canReclaim: true, reclaimFailure: "The repair was interrupted." }));

    expect(reclaimRow()?.dataset.description).toBe(
      "The last attempt failed: The repair was interrupted.",
    );
  });

  // Guards: what the phone did before stays for machines that cannot reclaim from here.
  it("keeps the copy row and the run-the-command footer for a machine that cannot reclaim", async () => {
    await render(status());

    expect(reclaimRow()).toBeNull();
    expect(copyRow()?.getAttribute("aria-label")).toBe("Studio Mac");
    expect(footer()).toContain(RUN_FOOTER);
    await press(copyRow()!);
    expect(mocks.copy).toHaveBeenCalledWith(status().compactCommand, { target: "command" });
  });

  it("keeps the copy row and the run-the-command footer on a connection that may not reclaim", async () => {
    mocks.denied.add(machine);
    await render(status({ canReclaim: true }));

    expect(reclaimRow()).toBeNull();
    expect(copyRow()).not.toBeNull();
    expect(footer()).toContain(RUN_FOOTER);
  });
});
