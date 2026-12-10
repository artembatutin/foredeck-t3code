import { describe, expect, it } from "@effect/vitest";
import { FactoryProjectSettings } from "@t3tools/contracts/fd/factory";
import * as Schema from "effect/Schema";

import { factoryCreateFinish } from "./createFinish.ts";

const settings = Schema.decodeUnknownSync(FactoryProjectSettings);
const automatic = settings({ pipeline: { start: "automatic" } });
const byOwner = settings({ pipeline: { start: "owner" } });
const ready = {
  supported: true,
  connected: true,
  startPermitted: true,
  labelsAllowed: true,
  settings: automatic,
};

describe("factoryCreateFinish", () => {
  it.each([
    { name: "automatic start where labels are allowed", input: ready, finish: "queue" },
    {
      name: "automatic start where labels are allowed, without the start grant",
      input: { ...ready, startPermitted: false },
      finish: "queue",
    },
    {
      name: "automatic start off where a delivery may start",
      input: { ...ready, settings: byOwner },
      finish: "deliver",
    },
    {
      name: "automatic start where the source takes no labels",
      input: { ...ready, labelsAllowed: false },
      finish: "deliver",
    },
    {
      name: "no Factory on the destination",
      input: { ...ready, supported: false },
      finish: "none",
    },
    {
      name: "no Factory with automatic start off",
      input: { ...ready, supported: false, settings: byOwner },
      finish: "none",
    },
    {
      name: "no start grant with automatic start off",
      input: { ...ready, settings: byOwner, startPermitted: false },
      finish: "none",
    },
    {
      name: "no start grant where the source takes no labels",
      input: { ...ready, labelsAllowed: false, startPermitted: false },
      finish: "none",
    },
    { name: "a disconnected destination", input: { ...ready, connected: false }, finish: "none" },
    { name: "settings not read yet", input: { ...ready, settings: null }, finish: "none" },
    {
      name: "settings not requested yet",
      input: { ...ready, settings: undefined },
      finish: "none",
    },
  ] as const)("offers $finish for $name", ({ input, finish }) => {
    expect(factoryCreateFinish(input)).toBe(finish);
  });
});
