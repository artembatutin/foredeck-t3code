import { type WorkStatusMark, workStatusMarkParts } from "./status.ts";

/**
 * One path of a status mark on a 24 unit grid, in the mark's colour: stroked 2 wide with round
 * ends and joins, or filled even-odd so a path's inner shapes cut holes.
 */
export interface WorkStatusMarkShape {
  readonly d: string;
  readonly stroke: boolean;
}

const RING = "M12 2a10 10 0 1 0 0 20a10 10 0 1 0 0-20";
const DISC = `${RING}Z`;
// The dashes of a draft's ring, as lucide's circle-dashed draws them.
const DASHED_RING = [
  "M10.1 2.182a10 10 0 0 1 3.8 0",
  "M13.9 21.818a10 10 0 0 1-3.8 0",
  "M17.609 3.721a10 10 0 0 1 2.69 2.7",
  "M2.182 13.9a10 10 0 0 1 0-3.8",
  "M20.279 17.609a10 10 0 0 1-2.7 2.69",
  "M21.818 10.1a10 10 0 0 1 0 3.8",
  "M3.721 6.391a10 10 0 0 1 2.7-2.69",
  "M6.391 20.279a10 10 0 0 1-2.69-2.7",
];

const round = (value: number) => Math.round(value * 1000) / 1000;

const circle = (x: number, y: number, r: number) =>
  `M${round(x - r)} ${round(y)}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`;

// A later status of a family carries one to three dots across the top of its ring.
const DOTS: ReadonlyArray<ReadonlyArray<number>> = [[], [12], [10, 14], [8.5, 12, 15.5]];
const dots = (variant: number) =>
  (DOTS[variant] ?? DOTS[DOTS.length - 1]!).map((x) => circle(x, 6.5, 1.5)).join("");

/** A wedge from twelve o'clock, filled clockwise to `fill` of the turn, inside the ring. */
const wedge = (fill: number) => {
  const angle = 2 * Math.PI * Math.min(Math.max(fill, 0.01), 0.99);
  const x = round(12 + 6 * Math.sin(angle));
  const y = round(12 - 6 * Math.cos(angle));
  return `M12 12V6A6 6 0 ${angle > Math.PI ? 1 : 0} 1 ${x} ${y}Z`;
};

const stroke = (d: string): WorkStatusMarkShape => ({ d, stroke: true });
const fill = (d: string): WorkStatusMarkShape => ({ d, stroke: false });

/**
 * How a mark draws, the same on every client. A family's first status draws its base shape; a
 * later one moves what sits inside the ring down to fit its dots above it.
 */
export const workStatusMarkShapes = (mark: WorkStatusMark): ReadonlyArray<WorkStatusMarkShape> => {
  const { family, variant, fill: share } = workStatusMarkParts(mark);
  const later = variant > 0;
  const dy = later ? 2 : 0;
  const marked = (shapes: ReadonlyArray<WorkStatusMarkShape>) =>
    later ? [...shapes, fill(dots(variant))] : shapes;
  switch (family) {
    case "draft":
      return marked(DASHED_RING.map(stroke));
    case "todo":
      return marked([stroke(RING)]);
    case "progress":
      return [stroke(RING), fill(wedge(share ?? 0.5))];
    case "review":
      return marked([stroke(RING), fill(circle(12, 12 + dy, 5))]);
    case "testing":
      return marked([
        stroke(RING),
        fill(later ? "M12 9 17 14 12 19 7 14Z" : "M12 5.5 18.5 12 12 18.5 5.5 12Z"),
      ]);
    case "blocked":
      return [fill(`${DISC}M6.5 ${10.5 + dy}v3h11v-3Z${later ? dots(variant) : ""}`)];
    case "done":
      return [
        fill(
          `${DISC}M6.3 ${12.4 + dy}l1.4-1.4 2.8 2.8 5.8-5.8 1.4 1.4-7.2 7.2Z${later ? dots(variant) : ""}`,
        ),
      ];
    case "cancelled":
      return marked([stroke(RING), stroke(`M15 ${9 + dy}l-6 6`), stroke(`M9 ${9 + dy}l6 6`)]);
    case "unknown":
      return marked([
        stroke(RING),
        stroke(`M9.09 ${9 + dy}a3 3 0 0 1 5.83 1c0 2-3 3-3 3`),
        stroke(`M12 ${17 + dy}h.01`),
      ]);
  }
};
