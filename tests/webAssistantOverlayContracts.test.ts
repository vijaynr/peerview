import { describe, expect, it } from "bun:test";
import { analysisRailPath, stylesPath } from "./webContractPaths";

describe("web assistant overlay contracts", () => {
  it("opens the AI Assistant from the selected review header", async () => {
    const source = await Bun.file(analysisRailPath).text();

    expect(source).toContain("close-analysis-panel");
    expect(source).toContain("analysis-tab-change");
    expect(source).toContain("AI Assistant");
  });

  it("renders the assistant as a right-side overlay with backdrop and tabs", async () => {
    const [source, styles] = await Promise.all([
      Bun.file(analysisRailPath).text(),
      Bun.file(stylesPath).text(),
    ]);

    expect(source).toContain("<dialog");
    expect(source).toContain(".showModal()");
    expect(source).toContain('aria-labelledby="cr-analysis-title"');
    expect(styles).toContain("inset: 0 0 0 auto;");
    expect(styles).toContain(".cr-analysis-dialog::backdrop");
    expect(source).toContain("border-b-2 border-primary");
    expect(source).toContain("AI Assistant");
    expect(source).toContain("review");
    expect(source).toContain("summary");
    expect(source).toContain("chat");
  });
});
