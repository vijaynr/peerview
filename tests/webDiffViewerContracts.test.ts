import { describe, expect, it } from "bun:test";
import { getVirtualWindow as getDiffWindow } from "../packages/web/src/virtual-window.js";
import { diffViewerPath, stylesPath } from "./webContractPaths";

describe("web diff viewer contracts", () => {
  it("keeps both scroll axes inside the code viewport", async () => {
    const source = await Bun.file(stylesPath).text();

    expect(source).toMatch(/\.cr-diff-viewer__file-list, \.cr-diff-viewer__code-scroll\s*\{[^}]*overflow: auto/);
    expect(source).toContain("overflow-anchor: none");
  });

  it("renders only the current window of files and lines", async () => {
    const source = await Bun.file(diffViewerPath).text();

    expect(source).toContain("files.slice(start, end)");
    expect(source).toContain("rows.slice(start, end)");
  });

  it("keeps the window bounded and can reach the end beyond browser layout limits", () => {
    const rows = 420_000;
    const rowHeight = 26;
    const height = 520;
    const initial = getDiffWindow(rows, { top: 0, height }, rowHeight);
    const last = getDiffWindow(rows, { top: initial.scrollHeight - height, height }, rowHeight);

    expect(initial.scrollHeight).toBeLessThan(rows * rowHeight);
    expect(initial.start).toBe(0);
    expect(initial.end).toBeLessThan(100);
    expect(last.end).toBe(rows);
    expect(last.end - last.start).toBeLessThan(100);
    expect(last.offset + (last.end - last.start) * rowHeight).toBe(last.scrollHeight);
  });

  it("does not leave an empty window when a filtered file list becomes shorter", () => {
    const range = getDiffWindow(2, { top: 180_000, height: 400 }, 36);
    expect(range).toEqual({ start: 0, end: 2, offset: 0, scrollHeight: 72 });
  });
});
