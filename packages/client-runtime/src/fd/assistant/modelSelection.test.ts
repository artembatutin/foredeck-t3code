import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";

import { resolveAssistantModelSelection } from "./modelSelection.ts";

const provider = (
  id: string,
  overrides: Partial<ServerProvider> = {},
  models: ReadonlyArray<{ slug: string; isDefault?: boolean }> = [{ slug: `${id}-model` }],
) =>
  ({
    instanceId: ProviderInstanceId.make(id),
    driver: id,
    enabled: true,
    installed: true,
    status: "ready",
    auth: { status: "authenticated" },
    models,
    ...overrides,
  }) as unknown as ServerProvider;

const selection = (id: string, model: string) => ({
  instanceId: ProviderInstanceId.make(id),
  model,
});

describe("resolveAssistantModelSelection", () => {
  it.each([
    {
      name: "keeps the model this client last picked, whatever its provider",
      providers: [provider("codex"), provider("claude")],
      preferred: [selection("claude", "opus"), selection("codex", "gpt")],
      expected: selection("claude", "opus"),
    },
    {
      name: "skips a pick whose provider cannot run and takes the next one",
      providers: [provider("codex", { installed: false }), provider("claude")],
      preferred: [selection("codex", "gpt"), null, selection("claude", "opus")],
      expected: selection("claude", "opus"),
    },
    {
      name: "falls back to a ready provider's default model before a warning one",
      providers: [
        provider("codex", { auth: { status: "unauthenticated" } } as Partial<ServerProvider>),
        provider("copilot", { status: "warning" }),
        provider("claude", {}, [{ slug: "haiku" }, { slug: "opus", isDefault: true }]),
      ],
      preferred: [selection("codex", "gpt")],
      expected: selection("claude", "opus"),
    },
    {
      name: "has nothing to offer when every provider is off, missing, signed out or failing",
      providers: [
        provider("a", { enabled: false }),
        provider("b", { installed: false }),
        provider("c", { availability: "unavailable" } as Partial<ServerProvider>),
        provider("d", { status: "error" }),
        provider("e", { auth: { status: "unauthenticated" } } as Partial<ServerProvider>),
        provider("f", {}, []),
      ],
      preferred: [selection("a", "x")],
      expected: null,
    },
  ])("$name", ({ providers, preferred, expected }) => {
    expect(resolveAssistantModelSelection({ providers, preferred })).toEqual(expected);
  });

  it("runs only on a provider the project allows", () => {
    const projectId = ProjectId.make("work");
    const settings = {
      providerInstances: {},
      projectSettingsOverrides: {
        [projectId]: {
          providerInstances: {
            [ProviderInstanceId.make("codex")]: { enabled: false },
            [ProviderInstanceId.make("claude")]: { enabled: true },
          },
        },
      },
    };
    expect(
      resolveAssistantModelSelection({
        providers: [provider("codex"), provider("claude", { enabled: false })],
        preferred: [selection("codex", "gpt")],
        project: { projectId, settings },
      }),
    ).toEqual(selection("claude", "claude-model"));
  });
});
