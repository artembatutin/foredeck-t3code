import { expect, it } from "vite-plus/test";

// Every fd source, tests aside, read as text.
const sources = import.meta.glob<string>(["../**/*.{ts,tsx}", "!../**/*.test.{ts,tsx}"], {
  eager: true,
  query: "?raw",
  import: "default",
});

it("reads the fd sources", () => {
  expect(Object.keys(sources).length).toBeGreaterThan(100);
});

it("draws every fd focus ring at ring-2, as the primitives do", () => {
  const thin = Object.entries(sources).flatMap(([path, text]) =>
    text
      .split("\n")
      .flatMap((line, index) =>
        /focus(?:-visible|-within)?:ring-1\b/.test(line) ? [`${path}:${index + 1}`] : [],
      ),
  );
  expect(thin).toEqual([]);
});
