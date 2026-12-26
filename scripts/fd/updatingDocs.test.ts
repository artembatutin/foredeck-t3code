// oxlint-disable effecttsgo/node-builtin-import -- Reads the checked-in user docs directly.
import { describe, expect, it } from "@effect/vitest";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const updatingGuide = NodeFS.readFileSync(
  NodePath.join(import.meta.dirname, "../../docs/user/updating.md"),
  "utf8",
);

// Upstream's guide sends readers to its packages, stores and release tracks, so an
// upstream update can bring those lines back.
describe("updating guide", () => {
  it.each(["over-the-air", "App Store", "Google Play", "npx t3@", "AUR", "(Beta)"])(
    "never mentions %s",
    (phrase) => {
      expect(updatingGuide).not.toContain(phrase);
    },
  );

  it("tells the reader to reinstall Foredeck", () => {
    expect(updatingGuide).toContain("reinstall");
  });
});
