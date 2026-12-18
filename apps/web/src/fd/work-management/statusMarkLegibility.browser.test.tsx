import {
  WORK_STATUS_FAMILIES,
  type WorkStatusMark,
  workStatusMarkShapes,
} from "@t3tools/client-runtime/fd/work-management";
import { describe, expect, it } from "vite-plus/test";

// The size list rows draw a status mark at, in CSS pixels at a device pixel ratio of 1.
const SIZE = 14;
const pixel = (units: number) => Math.floor((units / 24) * SIZE);

/** Where a later mark's dots sit: the circle the mark's paths end with, as `M x y a r r…`. */
const dotsOf = (mark: WorkStatusMark) => {
  const last = workStatusMarkShapes(mark).at(-1)!.d;
  const [, x, y, r] = /M([\d.]+) ([\d.]+)a([\d.]+) [\d.]+ 0 1 0 [\d.]+ 0a[^Z]*Z$/.exec(last)!;
  return { left: Number(x), y: Number(y), r: Number(r) };
};

/** The mark as every client draws it, rasterized at `SIZE`: each pixel's coverage, 0 to 1. */
const raster = async (mark: WorkStatusMark) => {
  const paths = workStatusMarkShapes(mark)
    .map((shape) =>
      shape.stroke
        ? `<path d="${shape.d}" fill="none" stroke="#000" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`
        : `<path d="${shape.d}" fill="#000" fill-rule="evenodd"/>`,
    )
    .join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 24 24">${paths}</svg>`;
  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = SIZE;
  canvas.height = SIZE;
  const context = canvas.getContext("2d")!;
  context.drawImage(image, 0, 0, SIZE, SIZE);
  const { data } = context.getImageData(0, 0, SIZE, SIZE);
  return (x: number, y: number) => data[(y * SIZE + x) * 4 + 3]! / 255;
};

/** Separate runs of covered pixels across the middle of the ring on row `y`. */
const runs = (at: (x: number, y: number) => number, y: number) => {
  let count = 0;
  let inside = false;
  // Columns well inside the ring, so its own stroke is not counted.
  for (let x = 3; x <= SIZE - 4; x += 1) {
    const covered = at(x, y) > 0.4;
    if (covered && !inside) count += 1;
    inside = covered;
  }
  return count;
};

const later = WORK_STATUS_FAMILIES.filter((family) => family !== "progress");

describe("a later status's dots at the 14px row size", () => {
  it.each([1, 2, 3])("show %i dots as that many separate dots in every family", async (count) => {
    for (const family of later) {
      const at = await raster(`${family}-${count}`);
      const row = pixel(dotsOf(`${family}-${count}`).y);
      // A filled family's dots are holes, so count the gaps in its fill instead.
      const filled = family === "blocked" || family === "done";
      const shown = filled
        ? (() => {
            let holes = 0;
            let open = false;
            for (let x = 3; x <= SIZE - 4; x += 1) {
              const hole = at(x, row) < 0.6;
              if (hole && !open) holes += 1;
              open = hole;
            }
            return holes;
          })()
        : runs(at, row);
      expect({ family, shown }).toEqual({ family, shown: count });
    }
  });

  it("leaves a clear row between the dots and what the family draws inside", async () => {
    for (const family of ["review", "testing", "cancelled", "unknown"] as const) {
      const at = await raster(`${family}-3`);
      const { y, r } = dotsOf(`${family}-3`);
      // The pixel row a unit under the dots' bottom edge: nothing the family draws reaches it.
      const below = pixel(y + r + 1);
      const between = Math.max(...Array.from({ length: 6 }, (_, index) => at(4 + index, below)));
      expect({ family, between: between < 0.35 }).toEqual({ family, between: true });
    }
  });
});
