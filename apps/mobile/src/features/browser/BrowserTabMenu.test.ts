import { expect, it } from "@effect/vitest";
import { PreviewSessionLookupError } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { vi } from "vite-plus/test";

import { reportBrowserTabFailure } from "./BrowserTabMenu";

const { alert } = vi.hoisted(() => ({ alert: vi.fn() }));

vi.mock("../../components/ui/Dialog", () => ({ alert }));
vi.mock("../../components/ui/ControlPill", () => ({ ControlPill: () => null }));
vi.mock("../../components/ui/Menu", () => ({ Menu: () => null }));
vi.mock("../../state/entities", () => ({ useEnvironmentPreviewTunnelOff: () => false }));
vi.mock("../../state/preview", () => ({ previewEnvironment: {} }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => undefined }));
vi.mock("./useOpenLocalPreview", () => ({ useOpenLocalPreview: () => undefined }));

it("alerts a failed browser tab request with its title and the error's message alone", () => {
  alert.mockReset();
  reportBrowserTabFailure(
    "Could not change this browser tab",
    AsyncResult.failure(
      Cause.fail(new PreviewSessionLookupError({ threadId: "thread-1", tabId: "tab-1" })),
    ),
  );
  expect(alert).toHaveBeenCalledExactlyOnceWith(
    "Could not change this browser tab",
    "Unknown preview session: thread=thread-1, tab=tab-1",
  );
  expect(alert.mock.calls[0]?.[1]).not.toContain("PreviewSessionLookupError");
});

it("alerts nothing for an interrupted browser tab request", () => {
  alert.mockReset();
  reportBrowserTabFailure(
    "Could not close this browser tab",
    AsyncResult.failure(Cause.interrupt()),
  );
  expect(alert).not.toHaveBeenCalled();
});

it("alerts nothing for a browser tab request that succeeds", () => {
  alert.mockReset();
  reportBrowserTabFailure("Could not change the viewport", AsyncResult.success(undefined));
  expect(alert).not.toHaveBeenCalled();
});
