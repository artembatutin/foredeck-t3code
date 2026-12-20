import { expect, it } from "vite-plus/test";

import { connectionNote } from "./settings.logic";

it("says the connection is view-only when the session cannot save it", () => {
  expect(connectionNote({ canSave: false })).toBe("view-only");
});

it("says nothing when the session can save the connection", () => {
  expect(connectionNote({ canSave: true })).toBeNull();
});
