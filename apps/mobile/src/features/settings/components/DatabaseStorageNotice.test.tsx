/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { DatabaseReclaimError, type DatabaseStorageStatus } from "@t3tools/contracts/settings";
import * as Cause from "effect/Cause";
import { RegistryContext } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

type ConfirmOptions = {
  readonly title: string;
  readonly message?: string;
  readonly confirmText: string;
  readonly onConfirm: () => void;
};

const mocks = vi.hoisted(() => ({
  alert: vi.fn<(title: string, message?: string) => void>(),
  confirm: vi.fn<(options: ConfirmOptions) => void>(),
  reclaim: vi.fn(),
  copy: vi.fn(),
}));

vi.mock("../../../components/ui/Dialog", () => ({ alert: mocks.alert, confirm: mocks.confirm }));
vi.mock("../../../i18n/formattingLocale", () => ({ useFormattingLocale: () => "en-US" }));
vi.mock("../../../components/ui/ListActionRow", () => ({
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
vi.mock("./SettingsSection", () => ({
  SettingsSection: (props: { title: string; footer?: string; children?: ReactNode }) => (
    <section aria-label={props.title}>
      {props.children}
      <footer>{props.footer}</footer>
    </section>
  ),
}));
vi.mock("../../../lib/copyTextWithHaptic", () => ({ copyTextWithHaptic: mocks.copy }));
vi.mock("../../../state/server", async () => {
  const Atom = await import("effect/reactivity/Atom");
  const recommendations = Atom.make<ReadonlyArray<unknown>>([]);
  return {
    recommendationsAtom: recommendations,
    serverEnvironment: { databaseCompactionRecommendations: () => recommendations },
  };
});
vi.mock("../../../state/use-atom-command", () => ({ useAtomCommand: () => mocks.reclaim }));
vi.mock("gt-react-native", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react-native")>();
  // The testing entry renders the English source with no provider and no React.
  const sourceGT = await gt.getGT();
  return { ...gt, useGT: () => sourceGT };
});

import { DatabaseStorageNotice } from "./DatabaseStorageNotice";
// @ts-expect-error The mock above adds the atom the test writes the recommendations to.
import { recommendationsAtom } from "../../../state/server";

const GiB = 1024 ** 3;
const RUN_FOOTER = "If a machine shows a command, run it there.";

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

const render = async (statusFor: DatabaseStorageStatus, reclaimable: boolean) => {
  registry.set(recommendationsAtom, [{ environmentId: machine, status: statusFor, reclaimable }]);
  await act(async () => {
    root.render(
      <RegistryContext value={registry}>
        <DatabaseStorageNotice
          targets={[{ environmentId: machine, label: "Studio Mac" } as never]}
        />
      </RegistryContext>,
    );
  });
};

const reclaimRow = () =>
  container.querySelector<HTMLButtonElement>('[aria-label^="Reclaim space on"]');
const copyRow = () =>
  container.querySelector<HTMLButtonElement>(`[data-description="${status().compactCommand}"]`);
const footer = () => container.querySelector("footer")?.textContent ?? "";
const press = async (element: HTMLElement) => {
  await act(async () => element.click());
};
const accept = () => act(async () => mocks.confirm.mock.calls.at(-1)![0].onConfirm());

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  registry = AtomRegistry.make();
  mocks.alert.mockReset();
  mocks.reclaim.mockReset();
  mocks.copy.mockReset();
  mocks.confirm.mockReset();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("DatabaseStorageNotice on the phone", () => {
  it("offers Reclaim instead of the command, and asks before calling it once", async () => {
    mocks.reclaim.mockResolvedValue(AsyncResult.success(undefined));
    await render(status({ canReclaim: true }), true);

    const row = reclaimRow();
    expect(row?.getAttribute("aria-label")).toBe("Reclaim space on Studio Mac");
    expect(row?.dataset.detail).toBe("2.0 GiB");
    expect(copyRow()).toBeNull();
    expect(footer()).not.toContain(RUN_FOOTER);

    await press(row!);
    expect(mocks.reclaim).not.toHaveBeenCalled();
    const { title, message } = mocks.confirm.mock.calls[0]![0];
    expect(title).toBe("Reclaim 2.0 GiB on Studio Mac?");
    // 5 GiB stays live, which databaseReclaimMinutes puts at 3 minutes.
    expect(message).toContain("Foredeck on Studio Mac stops");
    expect(message).toContain("offline for about 3 min");
    expect(message).toContain("Running agents stop");

    await accept();
    expect(mocks.reclaim).toHaveBeenCalledTimes(1);
    expect(mocks.reclaim).toHaveBeenCalledWith({ environmentId: machine, input: {} });
    expect(reclaimRow()?.disabled).toBe(true);
    expect(reclaimRow()?.getAttribute("aria-busy")).toBe("true");

    // The restart ends when the status reports a failure; the row can then be pressed again.
    await render(status({ canReclaim: true, reclaimFailure: "Disk full." }), true);
    expect(reclaimRow()?.disabled).toBe(false);
  });

  it("stays busy while the request runs", async () => {
    let settle: (value: unknown) => void = () => {};
    mocks.reclaim.mockReturnValue(new Promise((resolve) => (settle = resolve)));
    await render(status({ canReclaim: true, reclaimFailure: "Earlier failure." }), true);

    await press(reclaimRow()!);
    await accept();
    expect(reclaimRow()?.disabled).toBe(true);

    await act(async () => settle(AsyncResult.success(undefined)));
  });

  it("shows the error's message when the request fails, and can be pressed again", async () => {
    mocks.reclaim.mockResolvedValue(
      AsyncResult.failure(
        Cause.fail(new DatabaseReclaimError({ reason: "Reclaiming needs 5.0 GiB of free disk." })),
      ),
    );
    await render(status({ canReclaim: true }), true);

    await press(reclaimRow()!);
    await accept();

    const [title, message] = mocks.alert.mock.calls.at(-1)!;
    expect(title).toBe("Could not reclaim space on Studio Mac");
    expect(message).toBe("Reclaiming needs 5.0 GiB of free disk.");
    expect(reclaimRow()?.disabled).toBe(false);
  });

  it("names the reason the last attempt failed", async () => {
    await render(status({ canReclaim: true, reclaimFailure: "The repair was interrupted." }), true);

    expect(reclaimRow()?.dataset.description).toBe(
      "The last attempt failed: The repair was interrupted.",
    );
  });

  it("keeps the copy row and the run-the-command footer for a machine that cannot reclaim", async () => {
    await render(status(), false);

    expect(reclaimRow()).toBeNull();
    expect(copyRow()?.getAttribute("aria-label")).toBe("Studio Mac");
    expect(footer()).toContain(RUN_FOOTER);
    await press(copyRow()!);
    expect(mocks.copy).toHaveBeenCalledWith(status().compactCommand, { target: "command" });
  });
});
