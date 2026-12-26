import { expect, it } from "vite-plus/test";

import { secretProvidersNotice } from "./SecretsSettings.logic";

it("says a read-only session can view secret providers but not change them", () => {
  expect(secretProvidersNotice({ accessKind: "read-only", projectScoped: false })).toEqual({
    note: "view-only",
    emptyDescription: false,
  });
});

it("keeps the project-scoped note for every access kind", () => {
  for (const accessKind of ["editable", "read-only", "loading", "unavailable", "error"] as const) {
    expect(secretProvidersNotice({ accessKind, projectScoped: true })).toEqual({
      note: "project-scoped",
      emptyDescription: true,
    });
  }
});

it("shows no note and the add instruction to an editable session", () => {
  expect(secretProvidersNotice({ accessKind: "editable", projectScoped: false })).toEqual({
    note: null,
    emptyDescription: true,
  });
});

it("shows nothing new while access is loading, unavailable or in error", () => {
  for (const accessKind of ["loading", "unavailable", "error"] as const) {
    expect(secretProvidersNotice({ accessKind, projectScoped: false }).note).toBeNull();
  }
});
