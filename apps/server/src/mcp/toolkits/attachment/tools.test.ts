import { expect, it } from "@effect/vitest";

import { AttachmentToolkit } from "./tools.ts";

// The upload returns `attachmentId`, but each send entry names it `id`; only the description links them.
it("says in the t3_thread_send_attachments description where each entry's id comes from", () => {
  const description = AttachmentToolkit.tools.t3_thread_send_attachments.description;
  expect(description).toContain("`id`");
  expect(description).toContain("`attachmentId`");
  expect(description).toContain("Omit `threadId`");
});
