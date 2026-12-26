/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; native modules cannot load in Node. */
import { FACTORY_AUTOPILOT_LABEL, FACTORY_NEEDS_OWNER_LABEL } from "@t3tools/contracts/fd/factory";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

type AlertButton = { text: string; onPress?: () => void };
const alerts = vi.hoisted(() => ({
  shown: [] as Array<{
    title: string;
    buttons: ReadonlyArray<AlertButton>;
    options: { onDismiss?: () => void };
  }>,
}));
vi.mock("react-native", () => ({
  Alert: {
    alert: (
      title: string,
      _message: unknown,
      buttons: ReadonlyArray<AlertButton>,
      options: { onDismiss?: () => void },
    ) => alerts.shown.push({ title, buttons, options }),
  },
}));

const { confirmFactoryDeliver } = await import("./confirmNeedsOwner");

const text = { question: "Deliver anyway?", cancel: "Cancel", deliver: "Deliver" };
const waiting = { labels: [FACTORY_AUTOPILOT_LABEL, FACTORY_NEEDS_OWNER_LABEL] };
const press = (label: string) =>
  alerts.shown.at(-1)!.buttons.find((button) => button.text === label)!.onPress!();

beforeEach(() => {
  alerts.shown.length = 0;
});

describe("confirmFactoryDeliver on mobile", () => {
  it("goes ahead without asking for an item that does not wait on its owner", async () => {
    expect(await confirmFactoryDeliver({ labels: [FACTORY_AUTOPILOT_LABEL] }, text)).toBe(true);
    expect(await confirmFactoryDeliver({}, text)).toBe(true);
    expect(alerts.shown).toEqual([]);
  });

  it("asks for an item waiting on its owner and goes ahead only on Deliver", async () => {
    const declined = confirmFactoryDeliver(waiting, text);
    expect(alerts.shown.map(({ title }) => title)).toEqual(["Deliver anyway?"]);
    press("Cancel");
    expect(await declined).toBe(false);

    const accepted = confirmFactoryDeliver(waiting, text);
    press("Deliver");
    expect(await accepted).toBe(true);

    const dismissed = confirmFactoryDeliver(waiting, text);
    alerts.shown.at(-1)!.options.onDismiss!();
    expect(await dismissed).toBe(false);
  });
});
