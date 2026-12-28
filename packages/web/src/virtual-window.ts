const WINDOW_BLOCK = 16;
// Keep the synthetic spacer below browser layout height limits.
const MAX_SCROLL_HEIGHT = 8_000_000;

export type Viewport = { top: number; height: number };

export function getVirtualWindow(length: number, viewport: Viewport, rowHeight: number) {
  const totalHeight = length * rowHeight;
  const scrollHeight = Math.min(totalHeight, MAX_SCROLL_HEIGHT);
  const top = Math.max(0, Math.min(viewport.top, scrollHeight - viewport.height));
  const logicalTop = scrollHeight === totalHeight || scrollHeight <= viewport.height
    ? top
    : top * (totalHeight - viewport.height) / (scrollHeight - viewport.height);
  const first = Math.floor(logicalTop / rowHeight);
  const start = Math.max(0, Math.floor(first / WINDOW_BLOCK) * WINDOW_BLOCK - WINDOW_BLOCK);
  const end = Math.min(length, start + Math.ceil(viewport.height / rowHeight) + 3 * WINDOW_BLOCK);
  const offset = Math.max(0, start * rowHeight + top - logicalTop);
  return { start, end, offset, scrollHeight };
}
