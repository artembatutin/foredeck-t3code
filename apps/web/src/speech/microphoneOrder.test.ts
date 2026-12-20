import { describe, expect, it } from "vite-plus/test";

import { canForgetMicrophone, forgetMicrophone, type MicrophoneEntry } from "./microphoneOrder";

const headset: MicrophoneEntry = { kind: "device", deviceId: "headset", label: "Headset" };
const builtIn = { deviceId: "built-in", label: "Built-in Microphone" };

describe("canForgetMicrophone", () => {
  it("does not offer Forget on a saved microphone that is connected", () => {
    expect(canForgetMicrophone(headset, [builtIn, { deviceId: "headset", label: "Headset" }])).toBe(
      false,
    );
  });

  it("offers Forget on a saved microphone that is not connected", () => {
    expect(canForgetMicrophone(headset, [builtIn])).toBe(true);
  });

  it("offers Forget when no devices are listed", () => {
    expect(canForgetMicrophone(headset, [])).toBe(true);
  });

  it("offers Forget while device ids are hidden before permission", () => {
    expect(canForgetMicrophone(headset, [{ deviceId: "", label: "" }])).toBe(true);
  });

  it("never offers Forget on System default", () => {
    expect(canForgetMicrophone({ kind: "default" }, [])).toBe(false);
    expect(canForgetMicrophone({ kind: "default" }, [builtIn])).toBe(false);
  });
});

describe("forgetMicrophone", () => {
  it("removes a microphone that is not connected and keeps System default", () => {
    expect(forgetMicrophone([headset, { kind: "default" }], "device:headset")).toEqual([
      { kind: "default" },
    ]);
  });
});
