import { PREVIEW_ZOOM_LEVELS } from "@t3tools/contracts/preview";
import { describe, expect, it } from "vite-plus/test";

import { browserTabZoomSteps } from "./browserTabZoom";

const highest = PREVIEW_ZOOM_LEVELS[PREVIEW_ZOOM_LEVELS.length - 1]!;
const lowest = PREVIEW_ZOOM_LEVELS[0];

describe("browserTabZoomSteps", () => {
  it("has no level to zoom in to at the highest level, but one to zoom out to", () => {
    expect(browserTabZoomSteps(highest)).toMatchObject({ zoomIn: null, zoomOut: 4 });
  });

  it("has no level to zoom out to at the lowest level, but one to zoom in to", () => {
    expect(browserTabZoomSteps(lowest)).toMatchObject({ zoomIn: 0.33, zoomOut: null });
  });

  it("changes nothing with Actual size at 100%, and changes the zoom at 125%", () => {
    expect(browserTabZoomSteps(1).canReset).toBe(false);
    expect(browserTabZoomSteps(1.25)).toEqual({ zoomIn: 1.5, zoomOut: 1.1, canReset: true });
  });

  it("steps from 100% for a factor that is not a level", () => {
    expect(browserTabZoomSteps(1.2)).toEqual({ zoomIn: 1.1, zoomOut: 0.9, canReset: true });
  });
});
