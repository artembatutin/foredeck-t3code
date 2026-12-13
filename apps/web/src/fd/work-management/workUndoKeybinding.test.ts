import { DEFAULT_RESOLVED_KEYBINDINGS } from "@t3tools/shared/keybindings";
import { assert, describe, it } from "vite-plus/test";

import { resolveShortcutCommand } from "../../keybindings";

const undo = { key: "z", metaKey: false, ctrlKey: true, shiftKey: false, altKey: false };
const resolve = (context: Record<string, boolean>) =>
  resolveShortcutCommand(undo, DEFAULT_RESOLVED_KEYBINDINGS, { platform: "Win32", context });

describe("the default work undo binding", () => {
  it("takes mod+z on the Work page and leaves it to thread undo elsewhere", () => {
    assert.strictEqual(resolve({ workPage: true }), "work.undo");
    assert.strictEqual(resolve({}), "thread.undo");
  });

  it("leaves mod+z to a focused text field or terminal", () => {
    assert.isNull(resolve({ workPage: true, editableFocus: true }));
    assert.isNull(resolve({ workPage: true, terminalFocus: true }));
  });
});
