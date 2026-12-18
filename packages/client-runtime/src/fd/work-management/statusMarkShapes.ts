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

/**
 * A later status of a family carries one to three dots across the top of its ring. At the 14px
 * row size a unit is 0.58px: dots 3 units wide sit 2 units apart, at least 1.5 clear of the ring,
 * and what the family draws inside moves below them, 2 units clear.
 */
const DOT = { y: 9, r: 1.5 };
const DOTS: ReadonlyArray<ReadonlyArray<number>> = [[], [12], [9.5, 14.5], [7, 12, 17]];
const dots = (variant: number) =>
  (DOTS[variant] ?? DOTS[DOTS.length - 1]!).map((x) => circle(x, DOT.y, DOT.r)).join("");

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
 * later one draws what sits inside the ring smaller and lower, under its dots.
 */
export const workStatusMarkShapes = (mark: WorkStatusMark): ReadonlyArray<WorkStatusMarkShape> => {
  const { family, variant, fill: share } = workStatusMarkParts(mark);
  const later = variant > 0;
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
      return marked([stroke(RING), fill(later ? circle(12, 16, 3.25) : circle(12, 12, 5))]);
    case "testing":
      return marked([
        stroke(RING),
        fill(later ? "M12 12.5 15.5 16 12 19.5 8.5 16Z" : "M12 5.5 18.5 12 12 18.5 5.5 12Z"),
      ]);
    case "blocked":
      return [fill(`${DISC}${later ? `M8 13.5v3h8v-3Z${dots(variant)}` : "M6.5 10.5v3h11v-3Z"}`)];
    case "done":
      return [
        fill(
          `${DISC}${
            later
              ? `M7.8 16.2l1.2-1.2 2.3 2.3 4.7-4.7 1.2 1.2-5.9 5.9Z${dots(variant)}`
              : "M6.3 12.4l1.4-1.4 2.8 2.8 5.8-5.8 1.4 1.4-7.2 7.2Z"
          }`,
        ),
      ];
    case "cancelled":
      return marked(
        later
          ? [stroke(RING), stroke("M14 14l-4 4"), stroke("M10 14l4 4")]
          : [stroke(RING), stroke("M15 9l-6 6"), stroke("M9 9l6 6")],
      );
    case "unknown":
      return marked(
        later
          ? [stroke(RING), stroke("M10.25 15a1.75 1.75 0 0 1 3.4.6c0 1.15-1.65 1.75-1.65 1.75")]
          : [stroke(RING), stroke("M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"), stroke("M12 17h.01")],
      );
  }
};
