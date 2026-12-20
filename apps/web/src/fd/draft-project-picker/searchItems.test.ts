import { expect, it } from "vite-plus/test";

import { ADD_PROJECT_VALUE, searchPickerItems } from "./searchItems";

const noProject = { value: "no-project", label: "No project", detail: "Chat without a workspace" };
const web = { value: "web", label: "Web app", detail: "/home/me/code/frontend" };
const api = { value: "api", label: "Server", detail: "/home/me/code/backend" };
const addProject = { value: ADD_PROJECT_VALUE, label: "Add project", detail: "" };
const items = [noProject, web, api, addProject];

const contains = (text: string, search: string) =>
  text.toLowerCase().includes(search.toLowerCase());
const values = (search: string) =>
  searchPickerItems(items, search, contains).map((item) => item.value);

it("keeps every row in order for an empty search", () => {
  expect(values("")).toEqual(["no-project", "web", "api", ADD_PROJECT_VALUE]);
});

it("keeps Add project under a project matched by name", () => {
  expect(values("WEB")).toEqual(["web", ADD_PROJECT_VALUE]);
});

it("keeps Add project under a project matched by folder path", () => {
  expect(values("backend")).toEqual(["api", ADD_PROJECT_VALUE]);
});

it("leaves Add project alone when nothing matches", () => {
  expect(values("unknown-repo")).toEqual([ADD_PROJECT_VALUE]);
});

it("does not match Add project against the search", () => {
  expect(values("add")).toEqual([ADD_PROJECT_VALUE]);
});
