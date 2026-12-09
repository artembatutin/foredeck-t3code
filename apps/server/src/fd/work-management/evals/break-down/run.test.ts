import { describe, expect, it } from "@effect/vitest";

import { grade, isTestOrDocOnly } from "./grade.ts";

const item = (title: string) => ({ title, body: "" });
const bounds = { minItems: 2, maxItems: 5 };

describe("fd-break-down grader", () => {
  it("flags the test-only and docs-only stories of the owner's ten-story Break down", () => {
    for (const title of [
      "[Test] Result access",
      "[Doc] Verification runbook",
      "Integration tests for verification and callback",
      "Tests: result access",
      "Document the verification flow",
      "Write documentation for the partner callback",
      "Result access (tests only)",
    ]) {
      expect(isTestOrDocOnly(item(title)), title).toBe(true);
    }
  });

  it("leaves items that carry their tests and docs alone", () => {
    for (const title of [
      "Catalogs with their schema and seed data",
      "Verification admission from the file link",
      "Signed partner callback with retries",
      "Testing center catalog",
      "Saved searches API",
    ]) {
      expect(isTestOrDocOnly(item(title)), title).toBe(false);
    }
  });

  it("passes the owner's four items and fails the ten", () => {
    const four = [
      "Catalogs with their schema",
      "Verification admission",
      "Signed partner callback and routing",
      "Partner contract",
    ].map(item);
    expect(grade(bounds, four)).toEqual({ pass: true, reasons: [] });

    const ten = [
      "Partner contract",
      "Catalogs: document types and countries",
      "Catalogs: rejection reasons and levels",
      "Verification schema",
      "Verification admission",
      "[Test] Result access",
      "Webhook client",
      "Completion routing",
      "[Test] Integration",
      "[Doc] Runbook",
    ].map(item);
    expect(grade(bounds, ten)).toEqual({
      pass: false,
      reasons: [
        "10 items, more than 5",
        "test or docs only: [Test] Result access",
        "test or docs only: [Test] Integration",
        "test or docs only: [Doc] Runbook",
      ],
    });
  });

  it("fails a proposal folded into one item, and a turn that proposed nothing", () => {
    expect(grade(bounds, [item("Everything")]).pass).toBe(false);
    expect(grade(bounds, undefined)).toEqual({ pass: false, reasons: ["proposed nothing"] });
  });
});
