/**
 * The rect a menu opened at `point` anchors to. A menu hides once its anchor has left the window,
 * and a zero-size point on the window's edge counts as gone, as Shift+F10 on a flush row gives.
 */
export function menuPointRect(point: { readonly x: number; readonly y: number }): DOMRect {
  const within = (value: number, size: number) => Math.max(0, Math.min(value, size - 1));
  return new DOMRect(within(point.x, window.innerWidth), within(point.y, window.innerHeight), 1, 1);
}
