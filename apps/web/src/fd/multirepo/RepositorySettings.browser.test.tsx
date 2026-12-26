/* oxlint-disable t3code/no-mock-soup-in-tests -- written before the rule; the settings read a live environment connection. */
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { MULTIREPO_PROTOCOL_VERSION } from "@t3tools/contracts/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";

vi.mock("@t3tools/client-runtime/fd/multirepo", async (importOriginal) => {
  const allowedAtom = Atom.make(true);
  return {
    ...(await importOriginal<typeof import("@t3tools/client-runtime/fd/multirepo")>()),
    createRepositoryCommands: () => ({ setRepositories: { permissionAtom: () => allowedAtom } }),
  };
});
vi.mock("../../connection/runtime", () => ({ connectionAtomRuntime: {} }));
vi.mock("../../state/environments", () => ({ useConnectedEnvironmentIds: () => ["env-a"] }));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => async () => AsyncResult.success(undefined),
}));
vi.mock("../../components/settings/settingsLayout", () => ({
  SettingsSection: ({
    title,
    headerAction,
    children,
  }: {
    title: string;
    headerAction: ReactNode;
    children: ReactNode;
  }) => (
    <section aria-label={title}>
      {headerAction}
      {children}
    </section>
  ),
}));

import { RepositorySettings } from "./RepositorySettings";

const project = {
  environmentId: EnvironmentId.make("env-a"),
  id: ProjectId.make("project-a"),
  title: "app",
  workspaceRoot: "/work/app",
  repositories: [{ id: "repo-a", name: "app", rootPath: "/work/app" }],
} as unknown as EnvironmentProject;

it("names the empty name box of a new repository row", async () => {
  await using _screen = await render(
    <RepositorySettings
      project={project}
      serverConfig={
        { environment: { capabilities: { multiRepository: MULTIREPO_PROTOCOL_VERSION } } } as never
      }
      environmentLabel="This machine"
    />,
  );
  await page.getByRole("button", { name: "Add repository" }).click();

  const name = page.getByRole("textbox", { name: "Repository 2 name" });
  await expect.element(name).toHaveValue("");
  await expect.element(name).toHaveAttribute("placeholder", "Repository name");
  await expect
    .element(page.getByRole("textbox", { name: "Repository 2 path on This machine" }))
    .toHaveAttribute("placeholder", "Absolute path on this environment");
  await expect.element(page.getByRole("button", { name: "Save repositories" })).toBeDisabled();
});
