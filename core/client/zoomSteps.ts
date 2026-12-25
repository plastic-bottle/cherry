// The arithmetic of zooming a document view (the controls and Ctrl+scroll are in zoom.tsx).

export const ZOOM_STEPS = [0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
// Low enough for a large image fitted to the view (a 10,000-pixel scan fits at about 7%).
const MIN_ZOOM = 0.03;
// As far as "Fit width" goes in the PDF viewer; past it, pages take a lot of memory to draw.
const MAX_ZOOM = 4;
const clamp = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));

/**
 * The next step up (dir 1) or down (-1) from `zoom`. Past the ends of the steps, or when the next is
 * far away (a large image fitted small), half as much again, or a third less, at a time.
 */
export function stepZoom(zoom: number, dir: 1 | -1): number {
  const next = dir === 1 ? ZOOM_STEPS.find((z) => z > zoom + 0.001) : [...ZOOM_STEPS].reverse().find((z) => z < zoom - 0.001);
  const far = next === undefined || (dir === 1 ? next > zoom * 1.5 : next < zoom / 1.5);
  return clamp(far ? zoom * (dir === 1 ? 1.5 : 1 / 1.5) : next);
}

/** The zoom after a Ctrl+scroll by `deltaY`: a mouse wheel notch (about 100 pixels) is about a step; a pinch's small moves, a little. */
export function wheelZoom(zoom: number, deltaY: number, deltaMode = 0): number {
  const px = deltaMode === 1 ? deltaY * 33 : deltaMode === 2 ? deltaY * 400 : deltaY;
  return clamp(zoom * Math.exp(-px * 0.002));
}
