import { DEFAULT_PREVIEW_ZOOM_FACTOR, PREVIEW_ZOOM_LEVELS } from "@t3tools/contracts/preview";

const DEFAULT_ZOOM_INDEX = PREVIEW_ZOOM_LEVELS.indexOf(DEFAULT_PREVIEW_ZOOM_FACTOR);

export function browserTabZoomSteps(zoomFactor: number) {
  const index = PREVIEW_ZOOM_LEVELS.findIndex((level) => level === zoomFactor);
  const from = index < 0 ? DEFAULT_ZOOM_INDEX : index;
  return {
    zoomIn: PREVIEW_ZOOM_LEVELS[from + 1] ?? null,
    zoomOut: from > 0 ? PREVIEW_ZOOM_LEVELS[from - 1]! : null,
    canReset: zoomFactor !== DEFAULT_PREVIEW_ZOOM_FACTOR,
  };
}
